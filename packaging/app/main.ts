import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, dialog, Menu, nativeTheme, screen, session, shell } from 'electron'
import type { MenuItemConstructorOptions, WebPreferences } from 'electron'
import { DESKTOP_ID, DESKTOP_PROFILE, PRODUCT_NAME } from '../product.ts'
import { BackendFailure, startBackend } from './backend.ts'
import { enterApp } from './login.ts'
import { MIN_SIZE, navigation, restoreWindow, statusHtml } from './window.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const development = !app.isPackaged && process.argv.includes('--inklamp-dev')
const preferences: WebPreferences = { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: development }

function setupMenu() {
  const items: MenuItemConstructorOptions[] = []
  if (process.platform === 'darwin') {
    items.push({ label: PRODUCT_NAME, submenu: [
      { label: `关于 ${PRODUCT_NAME}`, role: 'about' },
      { type: 'separator' },
      { label: `退出 ${PRODUCT_NAME}`, role: 'quit' },
    ] })
  }
  items.push({ label: '编辑', submenu: [
    { label: '撤销', role: 'undo' },
    { label: '重做', role: 'redo' },
    { type: 'separator' },
    { label: '剪切', role: 'cut' },
    { label: '复制', role: 'copy' },
    { label: '粘贴', role: 'paste' },
    { label: '全选', role: 'selectAll' },
  ] })
  if (development) items.push({ label: '开发', submenu: [{ label: '开发者工具', role: 'toggleDevTools' }] })
  Menu.setApplicationMenu(Menu.buildFromTemplate(items))
}

function startDesktop(profile: string) {
  const statePath = join(profile, 'window.json')
  const logPath = join(profile, 'desktop.log')
  let main: BrowserWindow | undefined
  let backend: ReturnType<typeof startBackend> | undefined
  let origin: string | undefined
  let quitting = false
  let canQuit = false
  let started = false

  function log(message: string) {
    try { appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 }) } catch { /* 资料以外的日志写不了也继续启动 */ }
  }

  function showStatus(state: Parameters<typeof statusHtml>[0]) {
    if (!main || main.isDestroyed() || quitting) return
    const page = encodeURIComponent(statusHtml(state, logPath))
    void main.loadURL(`data:text/html;charset=utf-8,${page}`).catch(() => {})
  }

  function focusMain() {
    if (!main || main.isDestroyed() || quitting) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  }

  function restrictWindow(window: BrowserWindow) {
    const contents = window.webContents
    function openExternal(url: string) {
      void shell.openExternal(url).catch(() => log('系统浏览器未能打开链接。'))
    }
    contents.on('page-title-updated', (event) => event.preventDefault())
    contents.on('will-navigate', (event) => {
      const action = navigation(event.url, origin)
      if (action === 'internal') return
      event.preventDefault()
      if (action === 'external') openExternal(event.url)
    })
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame && navigation(event.url, origin) !== 'internal') event.preventDefault()
    })
    contents.setWindowOpenHandler(({ url }) => {
      const action = navigation(url, origin)
      if (action === 'internal') {
        // 同源的资料原图仍可在独立窗口里查看，主窗口保留在原页面。
        return { action: 'allow', overrideBrowserWindowOptions: { parent: window, title: PRODUCT_NAME, webPreferences: preferences } }
      }
      if (action === 'external') openExternal(url)
      return { action: 'deny' }
    })
    contents.on('did-create-window', (child) => restrictWindow(child))
  }

  async function open() {
    try {
      if (statSync(logPath).size > 64 * 1024) renameSync(logPath, join(profile, 'desktop-old.log'))
    } catch { /* 首次启动还没有日志 */ }
    log(`正在打开 ${PRODUCT_NAME}（Electron ${process.versions.electron}，Node ${process.versions.node}）。`)

    setupMenu()
    let saved = {}
    try { saved = JSON.parse(readFileSync(statePath, 'utf8')) ?? {} } catch { /* 窗口第一次打开或上次保存失败 */ }
    const placement = restoreWindow(saved, screen.getAllDisplays().map((display) => display.workArea))
    const browserSession = session.fromPartition(`persist:${DESKTOP_ID}`)
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    const win = new BrowserWindow({
      ...placement.bounds,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      title: PRODUCT_NAME,
      icon: process.platform === 'linux' ? join(import.meta.dirname, 'icons', 'icon.png') : undefined,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#101010' : '#fafafa',
      show: false,
      autoHideMenuBar: !development,
      webPreferences: { ...preferences, session: browserSession },
    })
    main = win
    restrictWindow(win)
    win.once('ready-to-show', () => {
      if (quitting) return
      if (placement.maximized) win.maximize()
      win.show()
    })
    win.on('close', () => {
      try {
        const bounds = { ...win.getNormalBounds(), maximized: win.isMaximized() }
        writeFileSync(statePath, JSON.stringify(bounds), { mode: 0o600 })
      } catch { log('未能保存窗口位置。') }
    })
    win.once('closed', () => {
      main = undefined
      if (!quitting) app.quit()
    })
    showStatus('opening')

    try {
      backend = startBackend(ROOT, log, () => {
        if (quitting || !started) return
        origin = undefined
        showStatus('crashed')
      })
      const { port, code } = await backend.ready
      if (quitting) return
      const local = `http://127.0.0.1:${port}`
      log(`本机服务就绪（端口 ${port}）。`)
      const signedIn = await enterApp(browserSession.fetch.bind(browserSession), local, code)
      if (quitting) return
      if (signedIn) await browserSession.cookies.flushStore()
      if (quitting) return
      log(signedIn ? '已自动登录。' : '已沿用登录状态。')
      origin = local
      browserSession.webRequest.onCompleted({ urls: [`${local}/api/logout`] }, (request) => {
        if (request.method === 'POST' && request.statusCode === 200 && request.url === `${local}/api/logout`) showStatus('signed-out')
      })
      await win.loadURL(`${local}/`)
      started = true
    } catch (error) {
      if (quitting) return
      const reason = error instanceof BackendFailure ? error.reason : 'startup'
      origin = undefined
      log(`启动失败（${reason}）。`)
      showStatus(reason)
      await backend?.stop()
    }
  }

  app.on('second-instance', () => {
    log('已唤起现有窗口。')
    focusMain()
  })
  app.on('activate', focusMain)
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (canQuit) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void (backend?.stop() ?? Promise.resolve()).finally(() => {
      canQuit = true
      app.quit()
    })
  })
  void app.whenReady().then(open).catch(() => {
    log('窗口打开失败。')
    if (main) showStatus('startup')
    else {
      dialog.showErrorBox(`${PRODUCT_NAME} 没能打开`, '请重新打开。仍然打不开时，请重新下载安装。')
      app.quit()
    }
  })
}

function launch() {
  app.setName(PRODUCT_NAME)
  app.setAppUserModelId(DESKTOP_ID)
  const profile = join(app.getPath('appData'), DESKTOP_PROFILE)
  try {
    // 会话目录独立存放。即便旧资料目录暂时搬不动，也不会抢先创建新资料目录。
    mkdirSync(profile, { recursive: true, mode: 0o700 })
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
  } catch {
    dialog.showErrorBox(`${PRODUCT_NAME} 没能打开`, `没法保存本机设置。请检查这个文件夹的权限，再重新打开。\n\n${profile}`)
    app.exit(1)
    return
  }
  if (app.requestSingleInstanceLock()) startDesktop(profile)
  else app.exit(0)
}

launch()
