import { MyStorage, SearchEngine, CurrentState, ALL_ENGINES, isUrlSupported, TypedMsg, getEngineObjOfUrl, storageManager, search_engine_t, parseUrlToGetQuery, objectAssign, getEngineById } from "./common";
// =======================================
// Storage
// =======================================
const STORAGE: MyStorage = storageManager.getDefaultData()

const MENUS_PARENT_ID = 'engine-switcher-search-selection'
const MENUS_ITEM_PREFIX = 'engine-switcher-engine:'

/** Firefox for Android does not implement browser.menus. */
function menusApiAvailable(): boolean {
    return typeof browser.menus !== 'undefined'
}

storageManager.getData().then((obj) => {
    console.log('[EngineSwitcher][background] first time (since current firefox instance startup) to get config from storage', obj)
    objectAssign(STORAGE, obj)
    syncContextMenus()
})
storageManager.onDataChanged((changes) => {
    console.log('[EngineSwitcher][background] storage changed!', changes)
    if (changes.enabledEngines) {
        STORAGE.enabledEngines = changes.enabledEngines.newValue
    }
    if (changes.floatButton) {
        STORAGE.floatButton = changes.floatButton.newValue
    }
    if (changes.contextMenu) {
        STORAGE.contextMenu = changes.contextMenu.newValue
        syncContextMenus()
    }
    if (changes.extra) {
        STORAGE.extra = changes.extra.newValue
    }
})


browser.runtime.onMessage.addListener((_ev: any) => {
    const ev = _ev as TypedMsg
    const reply = (r: TypedMsg) => Promise.resolve(r)
    switch (ev.type) {
        case 'getEnabledEnginesFromBg': return reply({ type: ev.type, data: getEnabledEngines()  })
        case 'openOptionsPage':
            browser.runtime.openOptionsPage()
            return Promise.resolve()
    }
})


function getEnabledEngines(): SearchEngine[] {
    const fin: SearchEngine[] = []
    for (const engineId of STORAGE.enabledEngines) {
        const engine = ALL_ENGINES.find(x => x.id === engineId)
        if (engine) {
            fin.push(engine)
        }
    }
    return fin
}

/**
 * Rebuild selection context menu from settings.
 * - Hidden when option is off (removeAll): addresses "don't want unused menu items".
 * - No-op when menus API missing (Firefox Android).
 */
async function syncContextMenus(): Promise<void> {
    if (!menusApiAvailable()) {
        return
    }
    try {
        await browser.menus.removeAll()
    } catch (err) {
        console.warn('[EngineSwitcher] menus.removeAll failed', err)
    }
    const cfg = STORAGE.contextMenu
    if (!cfg || !cfg.enabled || !cfg.engines || cfg.engines.length === 0) {
        return
    }
    try {
        await browser.menus.create({
            id: MENUS_PARENT_ID,
            title: 'Search selection with…',
            contexts: ['selection'],
        })
        for (const engineId of cfg.engines) {
            const engine = ALL_ENGINES.find(x => x.id === engineId)
            if (!engine) { continue }
            await browser.menus.create({
                id: MENUS_ITEM_PREFIX + engine.id,
                parentId: MENUS_PARENT_ID,
                title: engine.name.replace(/^🧪\s*/, ''),
                contexts: ['selection'],
            })
        }
    } catch (err) {
        console.warn('[EngineSwitcher] menus.create failed', err)
    }
}

if (menusApiAvailable()) {
    browser.menus.onClicked.addListener((info, tab) => {
        const menuId = String(info.menuItemId)
        if (!menuId.startsWith(MENUS_ITEM_PREFIX)) {
            return
        }
        const engineId = menuId.slice(MENUS_ITEM_PREFIX.length) as search_engine_t
        const engine = getEngineById(engineId)
        const text = (info.selectionText || '').trim()
        if (!engine || !text) {
            return
        }
        const url = engine.queryUrl.replace(/{}/, encodeURIComponent(text))
        // Prefer new tab so the page where selection was made is kept
        browser.tabs.create({ url, active: true }).catch((err) => {
            console.error('[EngineSwitcher] failed to open search tab', err)
            if (tab && tab.id !== undefined) {
                browser.tabs.update(tab.id, { url })
            }
        })
    })
}


async function getCurrentState (tabId: number, currentUrl?: string): Promise<CurrentState | null> {
    if (!currentUrl) {return null}
    const engines = getEnabledEngines()
    if (!isUrlSupported(currentUrl)) { return null }
    const engine = getEngineObjOfUrl(currentUrl)
    if (!engine) { console.error('[To Developer] This should not happened'); return null}
    let curIdx = engines.indexOf(engine)
    if (curIdx === -1) {
        curIdx = 0
    }
    const curEng = engines[curIdx]
    let keyword: string = 'ERROR'
    if (curEng.queryNeedContentScript) {
        console.log('Send to tab...')
        try {
            const msg: TypedMsg = { type: 'getQueryStringFromPage', data: '' }
            const res = await browser.tabs.sendMessage(tabId, msg) as TypedMsg
            if (res.type === 'getQueryStringFromPage') {
                keyword = res.data
            }
        } catch (err) {
            // If error, it means content_script doesn't run or respond
            console.error('Encounter an unexpected error, please report. Sorry!')
        }
    } else {
        keyword = parseUrlToGetQuery(curEng, currentUrl)
        console.log('keyword ===', keyword)
    }
    const nextEng = engines[(curIdx + 1) % engines.length]
    return {
        keyword: keyword,
        currentEngine: curEng,
        nextEngine: nextEng
    }
}


async function goToNextEngine (tab: browser.tabs.Tab) {
    if (!tab.id) { console.error('ERROR: What the snap?'); return }
    const state = await getCurrentState(tab.id, tab.url)
    if (!state) {return}
    browser.tabs.update(tab.id, {
        url: state.nextEngine.queryUrl.replace(/{}/, encodeURIComponent(state.keyword))
    })
}

browser.pageAction.onClicked.addListener(function (tab) {
    goToNextEngine(tab)
})

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) {
        // console.log(tabId, changeInfo)
        if (isUrlSupported(changeInfo.url)) {
            browser.pageAction.show(tabId)
        } else {
            browser.pageAction.hide(tabId)
        }
    }
});
