// 全局变量（跨文件共享，本文件在 app bundle 中最先加载）
// 注意: 使用 typeof 而不用 in 检查，避免 var 提升导致误判

// 阶段 5B-1：selectedAPIs / customAPIs 已迁至 src/core/state.ts。
// 这里保留 window getter/setter 代理，旧调用方零改动。
import { API_SITES, selectedAPIs, setSelectedAPIs, customAPIs, setCustomAPIs, scopedKey, isHiddenContentMode, remoteDefaultKeys, remoteHiddenDefaultKeys } from '../../core/state';
import type { CustomApiEntry } from '../../core/state';
import { getPrivacyTokenSync, unlockPrivacyMode } from '../privacy';
import { applyImportedSourcesFromCache } from './imported';
import { applyRemoteApiSitesFromCache, syncRemoteApiSites } from './remote';

export type { CustomApiEntry };

interface ApiConfigWindow extends Window {
    selectedAPIs?: string[];
    customAPIs?: CustomApiEntry[];
    // main.ts 里「远端源变化后重建设置页复选框」的具名入口（避免这里重复实现一遍）
    __LELETV_REFRESH_API_CHECKBOXES__?: () => void;
}

interface PrivacyModalOptions {
    title?: string;
    content: (body: HTMLElement, modal: HTMLElement) => void;
}

declare function showModal(options: PrivacyModalOptions): HTMLElement;
declare function showToast(message: string, type?: string, duration?: number): void;

const apiConfigWindow = window as ApiConfigWindow;
if (typeof apiConfigWindow.selectedAPIs === 'undefined') {
    apiConfigWindow.selectedAPIs = [];
}
if (typeof apiConfigWindow.customAPIs === 'undefined') {
    // 存储值可能被手工改坏 / 被其他版本写脏：解析失败就按空列表继续，不能让整个 bundle 起不来
    try {
        const parsed = JSON.parse(localStorage.getItem(scopedKey('customAPIs')) || '[]') as unknown;
        apiConfigWindow.customAPIs = Array.isArray(parsed) ? parsed as CustomApiEntry[] : [];
    } catch (e) {
        console.warn('[sources] 自定义源配置损坏，按空列表处理', e);
        apiConfigWindow.customAPIs = [];
    }
}
// 同步到 core/state 的共享状态（此后所有读写都走 state）
setSelectedAPIs(apiConfigWindow.selectedAPIs || []);
setCustomAPIs(apiConfigWindow.customAPIs || []);

// 私密模式开关：需要单独的「私密口令」（不是邀请码）。
// 口令提交给 Worker 校验，换回 12 小时隐私令牌；口令本身不落盘，页面里也没有任何口令的哈希。
// 有邀请码但没有私密口令的人，永远拿不到私密源列表。
function verifyAdminPassword(): Promise<boolean> {
    if (getPrivacyTokenSync()) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (value: boolean): void => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        showModal({
            title: '进入私密模式',
            content: (body, modal) => {
                body.innerHTML = `
                    <p class="v2-confirm-text">私密源是独立的一批站点，需要单独的访问口令（不是邀请码）。</p>
                    <div class="v2-field">
                        <input type="password" class="v2-input" data-role="privacy-password"
                               placeholder="私密模式口令" autocomplete="off" spellcheck="false">
                    </div>
                    <p class="v2-empty-line" data-role="privacy-error"></p>
                    <div class="v2-dialog-foot">
                        <button type="button" class="v2-btn v2-btn--secondary" data-role="cancel">取消</button>
                        <button type="button" class="v2-btn v2-btn--primary" data-role="confirm">进入</button>
                    </div>
                `;
                const input = body.querySelector('[data-role="privacy-password"]') as HTMLInputElement | null;
                const errorEl = body.querySelector('[data-role="privacy-error"]') as HTMLElement | null;
                const confirmBtn = body.querySelector('[data-role="confirm"]') as HTMLButtonElement | null;

                const submit = async (): Promise<void> => {
                    const password = input ? input.value : '';
                    if (!password) {
                        if (errorEl) errorEl.textContent = '请输入私密模式口令';
                        return;
                    }
                    if (confirmBtn) confirmBtn.disabled = true;
                    const result = await unlockPrivacyMode(password);
                    if (result.ok) {
                        modal.remove();
                        showToast('私密模式已开启', 'success');
                        finish(true);
                        return;
                    }
                    if (confirmBtn) confirmBtn.disabled = false;
                    if (errorEl) errorEl.textContent = result.error || '口令不正确';
                    if (input) input.select();
                };

                body.querySelector('[data-role="cancel"]')?.addEventListener('click', () => {
                    modal.remove();
                    finish(false);
                });
                if (confirmBtn) confirmBtn.addEventListener('click', submit);
                if (input) {
                    input.addEventListener('keydown', (event) => {
                        if (event.key === 'Enter') {
                            event.preventDefault();
                            void submit();
                        }
                    });
                    window.setTimeout(() => input.focus(), 30);
                }
                // 弹窗被 X 或遮罩关掉时也要解除等待，否则开关会一直转圈
                const observer = new MutationObserver(() => {
                    if (!document.body.contains(modal)) {
                        observer.disconnect();
                        finish(false);
                    }
                });
                observer.observe(document.body, { childList: true });
            },
        });
    });
}

// 重置数据源选择逻辑
export function resetDataSourceLogic(): void {
    // 清除所有相关的本地存储项
    localStorage.removeItem('dataSourceLogicVersion');
    localStorage.removeItem(scopedKey('selectedAPIs'));
    localStorage.removeItem('hasUserSelectedAPIs');
    localStorage.removeItem('lastRefreshTime');

    // 显示提示信息
    const defaultCount = getDefaultDataSources().length;
    showToast(isHiddenContentMode()
        ? '已重置，随机选取 5 个私密内容源'
        : (defaultCount ? `已重置，恢复默认 ${defaultCount} 个数据源` : '暂无可用数据源，请先配置 Worker'), 'success');

    // 重新初始化API复选框，应用新逻辑
    initAPICheckboxes();
}

// 初始化API复选框
export function initAPICheckboxes(): void {
    const container = document.getElementById('apiCheckboxes');
    if (!container) return;

    // 强制重新创建所有UI元素，确保每次刷新都能更新
    container.innerHTML = '';

    // 从当前版本开始，对所有用户应用新的数据源选择逻辑
    applyNewDataSourceLogic();

    // 立即更新选中的API数量显示
    updateSelectedApiCount();

    // 添加普通API组标题
    const normaldiv = document.createElement('div');
    normaldiv.id = 'normaldiv';
    normaldiv.className = 'contents';
    const normalTitle = document.createElement('div');
    normalTitle.className = 'api-group-title';
    // 标题与可见源都由当前数据域决定：正常域「普通资源」/ 隐藏域「私密资源采集站」
    if (isHiddenContentMode()) {
        normalTitle.className = 'api-group-title hidden';
        normalTitle.innerHTML = `私密片源 <span class="hidden-warning">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
        </span>`;
    } else {
        normalTitle.textContent = '全部片源';
    }
    normaldiv.appendChild(normalTitle);

    // 内置源已移除，首次启动或 Worker 未配置时可能暂时没有源
    if (!Object.keys(API_SITES).length) {
        normaldiv.innerHTML = '<p class="v2-empty-line">暂无数据源：请确认 Worker 已配置并已导入源</p>';
        container.appendChild(normaldiv);
        const statusEl = document.getElementById('siteStatus');
        if (statusEl) statusEl.textContent = '等待云端数据源';
        checkHiddenAPIsSelected();
        return;
    }

    // 只渲染当前数据域的源，另一个域的内容完全不出现
    Object.keys(API_SITES).forEach(apiKey => {
        const api = API_SITES[apiKey];
        if (isHiddenContentMode() ? !api.hidden : !!api.hidden) return;

        const checked = selectedAPIs.includes(apiKey);
        const origin = api.origin === 'import' ? 'import' : 'worker';

        // 顺序：呼吸圆点 → 源名称 → 开关。
        // data-origin / data-hidden 控制圆点颜色：
        //   普通源：Worker 绿、导入紫；私密源：Worker 绿、导入黄。
        const checkbox = document.createElement('label');
        checkbox.className = 'v2-src-item';
        checkbox.dataset.origin = origin;
        checkbox.dataset.hidden = api.hidden ? '1' : '0';
        checkbox.title = (origin === 'import' ? '导入源' : '云端源') + (api.hidden ? '（私密）' : '');
        checkbox.setAttribute('for', `api_${apiKey}`);
        checkbox.innerHTML = `
            <input type="checkbox" id="api_${apiKey}" class="v2-switch-input"
                   ${checked ? 'checked' : ''}
                   data-api="${apiKey}"
                   data-role="api-toggle">
            <span class="v2-src-dot" aria-hidden="true"></span>
            <span class="v2-src-name"></span>
            <span class="v2-switch" aria-hidden="true"></span>
        `;
        const nameEl = checkbox.querySelector('.v2-src-name');
        if (nameEl) nameEl.textContent = api.name;
        normaldiv.appendChild(checkbox);

        checkbox.querySelector('[data-role="api-toggle"]')?.addEventListener('change', function () {
            updateSelectedAPIs();
            checkHiddenAPIsSelected();
        });
    });
    container.appendChild(normaldiv);

    // 当前域的来源统计，放在已有的 dash-stats 行里，不额外占高度
    const visibleKeys = Object.keys(API_SITES).filter(key => {
        const api = API_SITES[key];
        return isHiddenContentMode() ? !!api.hidden : !api.hidden;
    });
    const importCount = visibleKeys.filter(key => API_SITES[key].origin === 'import').length;
    const workerCount = visibleKeys.length - importCount;
    const siteStatusEl = document.getElementById('siteStatus');
    if (siteStatusEl) {
        siteStatusEl.textContent = visibleKeys.length
            ? `云端 ${workerCount} · 导入 ${importCount}`
            : '';
    }

    // 自定义API的「隐藏资源站」标记由当前数据域决定，不允许手动改
    const hiddenFlagInput = document.getElementById('customApiIsHidden') as HTMLInputElement | null;
    if (hiddenFlagInput) {
        hiddenFlagInput.checked = isHiddenContentMode();
        hiddenFlagInput.disabled = true;
    }

    // 同步开关状态
    checkHiddenAPIsSelected();
}

// 数据源选择逻辑版本：升版本会让所有用户按下面的默认逻辑重新选源（v2 起默认固定 6 个源）
const DATA_SOURCE_LOGIC_VERSION = 'v2';

// 从当前版本开始，对所有用户应用新的数据源选择逻辑
export function applyNewDataSourceLogic(): void {
    const currentVersion = localStorage.getItem('dataSourceLogicVersion');
    const currentTime = Date.now();
    const dayInMs = 24 * 60 * 60 * 1000;

    // 按当前数据域取默认源（正常域固定 6 个，隐藏域随机 5 个）
    const defaultSelected = getDefaultDataSources();

    if (currentVersion !== DATA_SOURCE_LOGIC_VERSION) {
        setSelectedAPIs(defaultSelected.slice());
        localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));
        localStorage.setItem('lastRefreshTime', currentTime.toString());
        localStorage.setItem('hasUserSelectedAPIs', 'false');
        localStorage.setItem('dataSourceLogicVersion', DATA_SOURCE_LOGIC_VERSION);
    } else {
        const lastRefreshTime = localStorage.getItem('lastRefreshTime');
        const hasUserSelected = localStorage.getItem('hasUserSelectedAPIs') === 'true';

        if (lastRefreshTime && currentTime - parseInt(lastRefreshTime) >= dayInMs) {
            refreshDataSources(hasUserSelected);
        }

        const savedSelectedAPIs = localStorage.getItem(scopedKey('selectedAPIs'));
        if (savedSelectedAPIs) {
            setSelectedAPIs(JSON.parse(savedSelectedAPIs) as string[]);
        } else {
            setSelectedAPIs(defaultSelected.slice());
            localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));
            localStorage.setItem('lastRefreshTime', currentTime.toString());
            localStorage.setItem('hasUserSelectedAPIs', 'false');
        }

        // 远端源晚于首屏到达时 selectedAPIs 可能还是空数组；
        // 只要用户没有手动选择过，就补选当前域的默认源。
        if (!selectedAPIs.length && !hasUserSelected && defaultSelected.length) {
            setSelectedAPIs(defaultSelected.slice());
            localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));
            localStorage.setItem('lastRefreshTime', currentTime.toString());
        }
    }
}

// 换数据域后重读所有按域存放的源配置。
// customAPIs 在本模块加载时只读过一次（模块级快照，见文件顶部），换域后不重读就会继续用
// 旧域的自定义源；selectedAPIs 与 importedAPIs 同样按域隔离，这里一并按当前域重放一遍。
// 调用时机：hiddenContentMode 已写成新值之后、广播换域事件之前。
export function refreshScopedSources(): void {
    try {
        const raw = localStorage.getItem(scopedKey('customAPIs')) || '[]';
        const parsed = JSON.parse(raw) as unknown;
        apiConfigWindow.customAPIs = Array.isArray(parsed) ? parsed as CustomApiEntry[] : [];
    } catch (e) {
        console.error('读取自定义数据源失败:', e);
        apiConfigWindow.customAPIs = [];
    }
    setCustomAPIs(apiConfigWindow.customAPIs || []);

    // 远端源：私密源只在私密域下才下发（remote.ts 的 syncRemoteApiSites 按当前域决定是否请求
    // /api-sites/hidden），所以换域必须重新走一遍，否则进了私密域还是一个私密源都看不到。
    // 先同步套用本域缓存，再补一次网络拉取；列表晚到就再重画一遍（此时启动层还盖着，看不见）。
    applyRemoteApiSitesFromCache();

    // 导入源：两个域都合并进 API_SITES，重复调用幂等（同 URL 不会重复登记）
    applyImportedSourcesFromCache();

    // 内置源选择：按当前域重放默认源 / 已存选择
    applyNewDataSourceLogic();

    // 设置页片段在 DOM 中时立刻重画；不在设置页就是空操作
    initAPICheckboxes();
    renderCustomAPIsList();

    syncRemoteApiSites().then(function (changed) {
        // Worker 端默认源可能刚更新：没手动选过源时按新配置补选一次
        const defaultsChanged = applyRemoteDefaultsIfUnselected();
        if (!(changed && changed.length) && !defaultsChanged) return;
        if (typeof apiConfigWindow.__LELETV_REFRESH_API_CHECKBOXES__ === 'function') {
            apiConfigWindow.__LELETV_REFRESH_API_CHECKBOXES__();
        } else {
            initAPICheckboxes();
            renderCustomAPIsList();
        }
    }).catch(function (err) {
        console.warn('换域后拉取远端数据源失败，继续使用缓存:', err);
    });
}

// 刷新数据源
export function refreshDataSources(hasUserSelected: boolean): void {
    const currentTime = Date.now();
    const savedSelectedAPIs = localStorage.getItem(scopedKey('selectedAPIs')) || '[]';
    const currentSelectedAPIs = JSON.parse(savedSelectedAPIs) as string[];
    // 保留所有云端 / 导入源（含隐藏源）与有效自定义源；仅剔除已不存在的源
    const allDataSources = Object.keys(API_SITES);
    const updatedSelectedAPIs = currentSelectedAPIs.filter(api =>
        allDataSources.includes(api) || api.startsWith('custom_')
    );
    setSelectedAPIs(updatedSelectedAPIs);
    localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));
    localStorage.setItem('lastRefreshTime', currentTime.toString());
}

// 正常域没有 Worker 默认配置时的兜底数量；具体取哪些源由 Worker 下发顺序决定
const DEFAULT_SOURCE_COUNT = 6;

/**
 * 数据域内的默认选中源。
 *
 * 优先使用 Worker 面板里标记为「默认」的源（接口返回的 defaults，按面板顺序）；
 * 没有配置时保持旧逻辑：正常域取 Worker 下发顺序的前 6 个普通源，隐藏域随机抽 5 个私密源。
 * 没有源时返回空数组，等远端加载后补选。
 */
export function getDefaultDataSources(): string[] {
    const hiddenMode = isHiddenContentMode();
    const configured = hiddenMode ? remoteHiddenDefaultKeys : remoteDefaultKeys;
    // 只接受当前数据域里真实存在且未跨域的源，Worker 配错或源被停用/删除时静默忽略
    const fromWorker = configured.filter(key => {
        const api = API_SITES[key];
        return !!api && (hiddenMode ? !!api.hidden : !api.hidden);
    });
    if (fromWorker.length) return fromWorker;

    if (!hiddenMode) {
        const normalKeys = Object.keys(API_SITES).filter(
            key => API_SITES[key] && !API_SITES[key].hidden
        );
        return normalKeys.slice(0, DEFAULT_SOURCE_COUNT);
    }
    return getRandomDataSources(5);
}

/**
 * 远端默认源变化后，对「从未手动选过源」的用户重新应用一次默认选择。
 * 用户动过开关（hasUserSelectedAPIs = true）时不覆盖；返回是否发生了改动。
 */
export function applyRemoteDefaultsIfUnselected(): boolean {
    try {
        if (localStorage.getItem('hasUserSelectedAPIs') === 'true') return false;
        // 没有 Worker 默认配置时保持原行为，避免网络失败后把用户选择重置成兜底的前 6 个
        const configured = isHiddenContentMode() ? remoteHiddenDefaultKeys : remoteDefaultKeys;
        if (!configured.length) return false;
        const defaults = getDefaultDataSources();
        if (!defaults.length) return false;
        const same = defaults.length === selectedAPIs.length
            && defaults.every((key, index) => key === selectedAPIs[index]);
        if (same) return false;

        setSelectedAPIs(defaults.slice());
        localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));
        localStorage.setItem('lastRefreshTime', Date.now().toString());
        return true;
    } catch (e) {
        console.warn('应用远端默认源失败:', e);
        return false;
    }
}

// 随机选择指定数量的数据源（按当前数据域取池子：正常域取普通源，隐藏域取隐藏源）
// 仅隐藏域还在用；正常域的默认源见 getDefaultDataSources()
export function getRandomDataSources(count: number): string[] {
    const pool = Object.keys(API_SITES).filter(key =>
        isHiddenContentMode() ? !!API_SITES[key].hidden : !API_SITES[key].hidden
    );
    if (pool.length <= count) {
        return pool;
    }
    const shuffled = [...pool].sort(() => 0.5 - Math.random());
    return shuffled.slice(0, count);
}

// 同步"隐藏内容模式"开关的显示状态（当前数据域由开关本身决定，不再与源选择互斥）
export function checkHiddenAPIsSelected(): void {
    const hiddenModeToggle = document.getElementById('hiddenContentModeToggle') as HTMLInputElement | null;
    if (hiddenModeToggle) {
        hiddenModeToggle.checked = isHiddenContentMode();
    }
}

// 渲染自定义API列表（只列出当前数据域的条目，另一个域完全不出现）
export function renderCustomAPIsList(): void {
    const container = document.getElementById('customApisList');
    if (!container) return;

    const hiddenMode = isHiddenContentMode();
    const visible = customAPIs
        .map((api, index) => ({ api, index }))
        .filter(({ api }) => hiddenMode ? !!api.isHidden : !api.isHidden);

    if (visible.length === 0) {
        container.innerHTML = `<p class="v2-empty-line">${hiddenMode ? '尚未添加私密资源站' : '尚未添加自定义资源站'}</p>`;
        return;
    }

    container.innerHTML = '';
    visible.forEach(({ api, index }) => {
        const apiItem = document.createElement('div');
        apiItem.className = 'v2-custom-api';
        const esc = (v: unknown) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const hiddenTag = api.isHidden ? '<em>私密</em>' : '';
        apiItem.innerHTML = `
            <label class="v2-switch-wrap" for="custom_api_${index}">
                <input type="checkbox" id="custom_api_${index}"
                       class="v2-switch-input ${api.isHidden ? 'api-hidden' : ''}"
                       ${selectedAPIs.includes('custom_' + index) ? 'checked' : ''}
                       data-custom-index="${index}"
                       data-role="api-toggle" aria-label="启用 ${esc(api.name)}">
                <span class="v2-switch" aria-hidden="true"></span>
            </label>
            <div class="v2-custom-api-info">
                <div class="v2-custom-api-name">${hiddenTag}${esc(api.name)}</div>
                <div class="v2-custom-api-url" title="${esc(api.url)}">${esc(api.url)}</div>
                ${api.detail ? `<div class="v2-custom-api-url" title="${esc(api.detail)}">详情接口：${esc(api.detail)}</div>` : ''}
            </div>
            <div class="v2-custom-api-actions">
                <button type="button" class="v2-icon-btn" data-action="edit-custom-api" data-index="${index}" aria-label="编辑">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16.86 4.49 2.65 2.65M4 20l3.5-.9 11.3-11.3a1.87 1.87 0 0 0-2.65-2.65L4.85 16.45 4 20Z"/></svg>
                </button>
                <button type="button" class="v2-icon-btn is-danger" data-action="remove-custom-api" data-index="${index}" aria-label="删除">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7h14M10 11v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                </button>
            </div>
        `;
        container.appendChild(apiItem);
        apiItem.querySelector('[data-role="api-toggle"]')?.addEventListener('change', function () {
            updateSelectedAPIs();
            checkHiddenAPIsSelected();
        });
    });
}

// 编辑自定义API
export function editCustomApi(index: number): void {
    if (index < 0 || index >= customAPIs.length) return;
    const api = customAPIs[index];
    (document.getElementById('customApiName') as HTMLInputElement).value = api.name;
    (document.getElementById('customApiUrl') as HTMLInputElement).value = api.url;
    (document.getElementById('customApiDetail') as HTMLInputElement).value = api.detail || '';
    const isHiddenInput = document.getElementById('customApiIsHidden') as HTMLInputElement | null;
    if (isHiddenInput) isHiddenInput.checked = api.isHidden || false;
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.remove('hidden');
        const buttonContainer = form.querySelector('div:last-child') as HTMLElement;
        buttonContainer.innerHTML = `
            <button type="button" data-action="cancel-edit-custom-api" class="v2-btn v2-btn--secondary v2-btn--sm">取消</button>
            <button type="button" data-action="update-custom-api" data-index="${index}" class="v2-btn v2-btn--primary v2-btn--sm">保存</button>
        `;
    }
}

// 更新自定义API
export function updateCustomApi(index: number): void {
    if (index < 0 || index >= customAPIs.length) return;
    const nameInput = document.getElementById('customApiName') as HTMLInputElement;
    const urlInput = document.getElementById('customApiUrl') as HTMLInputElement;
    const detailInput = document.getElementById('customApiDetail') as HTMLInputElement | null;
    const isHiddenInput = document.getElementById('customApiIsHidden') as HTMLInputElement | null;
    const name = nameInput.value.trim();
    let url = urlInput.value.trim();
    const detail = detailInput ? detailInput.value.trim() : '';
    if (!name || !url) {
        showToast('请填写名称和接口地址', 'warning');
        return;
    }
    if (!/^https?:\/\/.+/.test(url)) {
        showToast('接口地址需以 http:// 或 https:// 开头', 'warning');
        return;
    }
    if (url.endsWith('/')) url = url.slice(0, -1);
    // 隐藏标记由当前数据域决定，与复选框无关；isAdult 来自导入的 LibreTV 源，编辑后保留
    customAPIs[index] = { name, url, detail, isHidden: isHiddenContentMode(), isAdult: customAPIs[index].isAdult === true };
    localStorage.setItem(scopedKey('customAPIs'), JSON.stringify(customAPIs));
    renderCustomAPIsList();
    checkHiddenAPIsSelected();
    restoreAddCustomApiButtons();
    nameInput.value = '';
    urlInput.value = '';
    if (detailInput) detailInput.value = '';
    if (isHiddenInput) isHiddenInput.checked = false;
    document.getElementById('addCustomApiForm')?.classList.add('hidden');
    showToast('已保存：' + name, 'success');
}

// 取消编辑自定义API
export function cancelEditCustomApi(): void {
    // 清空表单
    (document.getElementById('customApiName') as HTMLInputElement).value = '';
    (document.getElementById('customApiUrl') as HTMLInputElement).value = '';
    (document.getElementById('customApiDetail') as HTMLInputElement).value = '';
    const isHiddenInput = document.getElementById('customApiIsHidden') as HTMLInputElement | null;
    if (isHiddenInput) isHiddenInput.checked = false;

    // 隐藏表单
    document.getElementById('addCustomApiForm')?.classList.add('hidden');

    // 恢复添加按钮
    restoreAddCustomApiButtons();
}

// 恢复自定义API添加按钮
function restoreAddCustomApiButtons(): void {
    const form = document.getElementById('addCustomApiForm');
    if (!form) return;
    const buttonContainer = form.querySelector('div:last-child') as HTMLElement | null;
    if (!buttonContainer) return;
    buttonContainer.innerHTML = `
        <button type="button" data-action="cancel-add-custom-api" class="v2-btn v2-btn--secondary v2-btn--sm">取消</button>
        <button type="button" data-action="add-custom-api" class="v2-btn v2-btn--primary v2-btn--sm">添加</button>
    `;
}

// 更新选中的API列表
function updateSelectedAPIs(): void {
    // 获取所有内置API复选框
    const builtInApiCheckboxes = document.querySelectorAll<HTMLInputElement>('#apiCheckboxes input:checked');

    // 获取选中的内置API
    const builtInApis = Array.from(builtInApiCheckboxes).map(input => input.dataset.api as string);

    // 获取选中的自定义API
    const customApiCheckboxes = document.querySelectorAll<HTMLInputElement>('#customApisList input:checked');
    const customApiIndices = Array.from(customApiCheckboxes).map(input => 'custom_' + input.dataset.customIndex);

    // 合并内置和自定义API
    setSelectedAPIs([...builtInApis, ...customApiIndices]);

    // 保存到localStorage（当前数据域）
    localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));
    // 标记用户已经做过选择
    localStorage.setItem('hasUserSelectedAPIs', 'true');

    // 更新显示选中的API数量
    updateSelectedApiCount();
}

// 更新选中的API数量显示
export function updateSelectedApiCount(): void {
    const countEl = document.getElementById('selectedApiCount');
    if (countEl) {
        countEl.textContent = String(selectedAPIs.length);
    }
}

// 全选或取消全选API
export function selectAllAPIs(selectAll = true, excludeHidden = false): void {
    const checkboxes = document.querySelectorAll<HTMLInputElement>('#apiCheckboxes input[type="checkbox"]');

    checkboxes.forEach(checkbox => {
        if (excludeHidden && checkbox.classList.contains('api-hidden')) {
            checkbox.checked = false;
        } else {
            checkbox.checked = selectAll;
        }
    });

    updateSelectedAPIs();
    checkHiddenAPIsSelected();
}

// 显示添加自定义API表单
export function showAddCustomApiForm(): void {
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.remove('hidden');
    }
}

// 取消添加自定义API - 修改函数来重用恢复按钮逻辑
export function cancelAddCustomApi(): void {
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.add('hidden');
        (document.getElementById('customApiName') as HTMLInputElement).value = '';
        (document.getElementById('customApiUrl') as HTMLInputElement).value = 'https://xxx.example.com/api.php/provide/vod/';
        (document.getElementById('customApiDetail') as HTMLInputElement).value = '';
        const isHiddenInput = document.getElementById('customApiIsHidden') as HTMLInputElement | null;
        if (isHiddenInput) isHiddenInput.checked = false;

        // 确保按钮是添加按钮
        restoreAddCustomApiButtons();
    }
}

// 添加自定义API
export function addCustomApi(): void {
    const nameInput = document.getElementById('customApiName') as HTMLInputElement;
    const urlInput = document.getElementById('customApiUrl') as HTMLInputElement;
    const detailInput = document.getElementById('customApiDetail') as HTMLInputElement | null;
    const isHiddenInput = document.getElementById('customApiIsHidden') as HTMLInputElement | null;
    const name = nameInput.value.trim();
    let url = urlInput.value.trim();
    const detail = detailInput ? detailInput.value.trim() : '';
    if (!name || !url) {
        showToast('请填写名称和接口地址', 'warning');
        return;
    }
    if (!/^https?:\/\/.+/.test(url)) {
        showToast('接口地址需以 http:// 或 https:// 开头', 'warning');
        return;
    }
    if (url === 'https://xxx.example.com/api.php/provide/vod/') {
        showToast('请把示例地址替换为实际的接口地址', 'warning');
        return;
    }
    if (url.endsWith('/')) {
        url = url.slice(0, -1);
    }
    // 隐藏标记由当前数据域决定，与复选框无关
    customAPIs.push({ name, url, detail, isHidden: isHiddenContentMode() });
    localStorage.setItem(scopedKey('customAPIs'), JSON.stringify(customAPIs));
    const newApiIndex = customAPIs.length - 1;
    selectedAPIs.push('custom_' + newApiIndex);
    localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));

    // 重新渲染自定义API列表
    renderCustomAPIsList();
    updateSelectedApiCount();
    checkHiddenAPIsSelected();
    nameInput.value = '';
    urlInput.value = '';
    if (detailInput) detailInput.value = '';
    if (isHiddenInput) isHiddenInput.checked = false;
    document.getElementById('addCustomApiForm')?.classList.add('hidden');
    showToast('已添加：' + name, 'success');
}

// 移除自定义API
export function removeCustomApi(index: number): void {
    if (index < 0 || index >= customAPIs.length) return;

    const apiName = customAPIs[index].name;

    // 从列表中移除API
    customAPIs.splice(index, 1);
    localStorage.setItem(scopedKey('customAPIs'), JSON.stringify(customAPIs));

    // 从选中列表中移除此API
    const customApiId = 'custom_' + index;
    setSelectedAPIs(selectedAPIs.filter(id => id !== customApiId));

    // 更新大于此索引的自定义API索引
    setSelectedAPIs(selectedAPIs.map(id => {
        if (id.startsWith('custom_')) {
            const currentIndex = parseInt(id.replace('custom_', ''));
            if (currentIndex > index) {
                return 'custom_' + (currentIndex - 1);
            }
        }
        return id;
    }));

    localStorage.setItem(scopedKey('selectedAPIs'), JSON.stringify(selectedAPIs));

    // 重新渲染自定义API列表
    renderCustomAPIsList();

    // 更新选中的API数量
    updateSelectedApiCount();

    // 重新检查隐藏API选中状态
    checkHiddenAPIsSelected();

    showToast('已删除：' + apiName, 'info');
}

// 阶段 5A-4 过渡期兼容桥：app bundle 切 ESM 入口后，
// 未改造的模块仍通过裸名 / window 访问这些符号。5B 全部改为 import 后删除本段。
Object.assign(window, {
  verifyAdminPassword,
  resetDataSourceLogic,
  initAPICheckboxes,
  DATA_SOURCE_LOGIC_VERSION,
  applyNewDataSourceLogic,
  getDefaultDataSources,
  applyRemoteDefaultsIfUnselected,
  getRandomDataSources,
  checkHiddenAPIsSelected,
  renderCustomAPIsList,
  editCustomApi,
  updateCustomApi,
  cancelEditCustomApi,
  updateSelectedApiCount,
  selectAllAPIs,
  showAddCustomApiForm,
  cancelAddCustomApi,
  addCustomApi,
  removeCustomApi
});

Object.defineProperty(window, 'selectedAPIs', {
  get: () => selectedAPIs,
  set: (v) => { setSelectedAPIs(v); },
  configurable: true,
});

Object.defineProperty(window, 'customAPIs', {
  get: () => customAPIs,
  set: (v) => { setCustomAPIs(v); },
  configurable: true,
});

// 阶段 5B-1 过渡期类型桥：sources/config.ts 已成为 ESM 模块，未改造的全局脚本
// 仍以裸名访问这些符号（运行时由上方 window 兼容桥提供）。5B-3 改为 import 后删除。
declare global {
  function verifyAdminPassword(): Promise<boolean>;
  function resetDataSourceLogic(): void;
  function initAPICheckboxes(): void;
  const DATA_SOURCE_LOGIC_VERSION: string;
  function applyNewDataSourceLogic(): void;
  function getDefaultDataSources(): string[];
  function applyRemoteDefaultsIfUnselected(): boolean;
  function getRandomDataSources(count: number): string[];
  function checkHiddenAPIsSelected(): void;
  function renderCustomAPIsList(): void;
  function editCustomApi(index: number): void;
  function updateCustomApi(index: number): void;
  function cancelEditCustomApi(): void;
  function updateSelectedApiCount(): void;
  function selectAllAPIs(selectAll?: boolean, excludeHidden?: boolean): void;
  function showAddCustomApiForm(): void;
  function cancelAddCustomApi(): void;
  function addCustomApi(): void;
  function removeCustomApi(index: number): void;
}
