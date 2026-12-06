/**
 * node --test 用的最小浏览器桩。
 *
 * 只覆盖被测试模块在「导入阶段 + 少量直接调用」会碰到的 API：属性表、行内样式变量、
 * 按 id 注册的元素、window 事件总线。业务函数没有调用就不会触达更多 DOM。
 * 测试文件先 `import './dom-stub'`，再动态 import 目标模块。
 */

type AnyFn = (...args: unknown[]) => unknown;

const noop: AnyFn = () => undefined;

// ==================== 元素桩 ====================

export interface StubElement {
  id: string;
  innerHTML: string;
  textContent: string;
  hidden: boolean;
  value: string;
  checked: boolean;
  disabled: boolean;
  dataset: Record<string, string>;
  style: {
    display: string;
    setProperty: (key: string, value: string) => void;
    removeProperty: (key: string) => void;
    getPropertyValue: (key: string) => string;
  };
  classList: {
    add: (...names: string[]) => void;
    remove: (...names: string[]) => void;
    toggle: (name: string, force?: boolean) => boolean;
    contains: (name: string) => boolean;
  };
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
  removeAttribute: (name: string) => void;
  hasAttribute: (name: string) => boolean;
  appendChild: (child: unknown) => unknown;
  insertBefore: (child: unknown) => unknown;
  querySelector: (selector: string) => StubElement | null;
  querySelectorAll: (selector: string) => StubElement[];
  addEventListener: AnyFn;
  removeEventListener: AnyFn;
  getBoundingClientRect: () => { top: number; left: number; width: number; height: number; bottom: number; right: number };
}

/** 建一个元素桩；要参与 document.getElementById 查找就传 id 并 registerElement */
export function createStubElement(id?: string): StubElement {
  // 元素只记录写入过的样式变量（--poster、--color-primary 等），测试据此断言「值有没有被套用」
  const vars = new Map<string, string>();
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  let html = '';

  const el: StubElement = {
    id: id ?? '',
    get innerHTML(): string { return html; },
    // 赋值时顺带解析出可被 querySelector 命中的子节点（历史列表这类「先写 HTML 再筛子项」的代码要用）
    set innerHTML(value: string) { html = String(value); },
    textContent: '',
    hidden: false,
    value: '',
    checked: false,
    disabled: false,
    dataset: {},
    style: {
      display: '',
      setProperty: (key: string, value: string): void => { vars.set(key, value); },
      removeProperty: (key: string): void => { vars.delete(key); },
      getPropertyValue: (key: string): string => vars.get(key) ?? '',
    },
    classList: {
      add: (...names: string[]): void => { names.forEach(name => classes.add(name)); },
      remove: (...names: string[]): void => { names.forEach(name => classes.delete(name)); },
      toggle: (name: string, force?: boolean): boolean => {
        const on = force === undefined ? !classes.has(name) : force;
        if (on) classes.add(name); else classes.delete(name);
        return on;
      },
      contains: (name: string): boolean => classes.has(name),
    },
    setAttribute: (name: string, value: string): void => { attrs.set(name, String(value)); },
    getAttribute: (name: string): string | null => attrs.get(name) ?? null,
    removeAttribute: (name: string): void => { attrs.delete(name); },
    hasAttribute: (name: string): boolean => attrs.has(name),
    appendChild: (child: unknown): unknown => child,
    insertBefore: (child: unknown): unknown => child,
    querySelector: (selector: string): StubElement | null => {
      const found = childrenOf(html, selector);
      return found.length ? found[0] : null;
    },
    querySelectorAll: (selector: string): StubElement[] => childrenOf(html, selector),
    addEventListener: noop,
    removeEventListener: noop,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 }),
  };
  return el;
}

/** 从一段 HTML 里挑出匹配选择器的子节点桩（只认 class 选择器，够业务函数用） */
function childrenOf(html: string, selector: string): StubElement[] {
  if (!selector.startsWith('.')) return [];
  const cls = selector.slice(1);
  const hits: StubElement[] = [];
  const tagRe = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    const raw = m[2];
    const classMatch = raw.match(/\bclass\s*=\s*"([^"]*)"/i);
    const names = (classMatch ? classMatch[1] : '').split(/\s+/).filter(Boolean);
    if (names.indexOf(cls) === -1) continue;
    const child = createStubElement();
    names.forEach(name => child.classList.add(name));
    const attrRe = /\b([a-z0-9-]+)\s*=\s*"([^"]*)"/gi;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(raw))) {
      const key = a[1].toLowerCase();
      child.setAttribute(key, a[2]);
      if (key.indexOf('data-') === 0) child.dataset[key.slice(5)] = a[2];
    }
    hits.push(child);
  }
  return hits;
}


const elements = new Map<string, StubElement>();

/** 把一个元素桩登记给 document.getElementById；返回同一个对象方便链式使用 */
export function registerElement(id: string, el?: StubElement): StubElement {
  const node = el ?? createStubElement(id);
  node.id = id;
  elements.set(id, node);
  return node;
}

/** 清空元素登记表（同一个测试文件里多个用例互不干扰） */
export function clearElements(): void {
  elements.clear();
}

// ==================== document ====================

const htmlVars = new Map<string, string>();
const htmlAttrs = new Map<string, string>();

const documentElementStub = {
  setAttribute: (name: string, value: string): void => { htmlAttrs.set(name, String(value)); },
  removeAttribute: (name: string): void => { htmlAttrs.delete(name); },
  getAttribute: (name: string): string | null => htmlAttrs.get(name) ?? null,
  hasAttribute: (name: string): boolean => htmlAttrs.has(name),
  classList: {
    add: noop, remove: noop, toggle: noop, contains: (): boolean => false,
  },
  style: {
    setProperty: (key: string, value: string): void => { htmlVars.set(key, value); },
    removeProperty: (key: string): void => { htmlVars.delete(key); },
    getPropertyValue: (key: string): string => htmlVars.get(key) ?? '',
  },
};

const documentStub = {
  readyState: 'complete',
  documentElement: documentElementStub,
  body: {
    classList: { add: noop, remove: noop },
    appendChild: noop,
    removeChild: noop,
  },
  addEventListener: noop,
  removeEventListener: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: (id: string): StubElement | null => elements.get(id) ?? null,
  createElement: (): StubElement => createStubElement(),
};

// ==================== localStorage / window ====================

const store = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string): string | null => store.get(key) ?? null,
  setItem: (key: string, value: string): void => { store.set(key, String(value)); },
  removeItem: (key: string): void => { store.delete(key); },
  clear: (): void => { store.clear(); },
};

const mediaQuery = {
  matches: false,
  addEventListener: noop,
  removeEventListener: noop,
};

type EventHandler = (event: unknown) => void;

const listeners = new Map<string, EventHandler[]>();

const windowStub = {
  location: { origin: 'http://localhost', href: 'http://localhost/' },
  localStorage: localStorageStub,
  matchMedia: () => mediaQuery,
  addEventListener: (type: string, handler: EventHandler): void => {
    const list = listeners.get(type) ?? [];
    list.push(handler);
    listeners.set(type, list);
  },
  removeEventListener: (type: string, handler: EventHandler): void => {
    const list = listeners.get(type);
    if (!list) return;
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  },
  // 真派发：事件总线是换域测试的核心（leletv:domainchange 要能被 onDomainChange 收到）
  dispatchEvent: (event: { type: string }): boolean => {
    const list = listeners.get(event.type) ?? [];
    list.slice().forEach(handler => handler(event));
    return true;
  },
  setTimeout,
  clearTimeout,
  devicePixelRatio: 1,
};

class CustomEventStub {
  type: string;
  detail: unknown;

  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

/** 海报封面 404 探测用：只记录请求地址，不会真的发请求 */
class ImageStub {
  src = '';
  onerror: (() => void) | null = null;
  onload: (() => void) | null = null;
}

const globals = globalThis as unknown as Record<string, unknown>;
globals.window = windowStub;
globals.document = documentStub;
globals.localStorage = localStorageStub;
globals.CustomEvent = CustomEventStub;
globals.Image = ImageStub;
