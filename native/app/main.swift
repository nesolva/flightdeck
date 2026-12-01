// Flightdeck.app: how many things wait on you, in the menu bar and the first five of them; the board in a window of
// its own; and Flightdeck's notifications.
//
// It reads server.json from the data dir, follows /api/events as the app's stream (it receives `notify` and `show`
// there) and reads /api/board when the board changes. A click on the menu-bar item shows the window at the first item;
// a right or Control click shows the list. It writes two things, both from a click: a one-hour snooze and a request to
// open a session. It outlives the daemon: without a server it says so and offers to start it.
//
//   Flightdeck [--home <data dir>] [--background] [--trace]
//
// The data dir is FLIGHTDECK_HOME, else --home, else ~/.flightdeck. --background starts without a window.
// --trace is for checking it without a screen to look at: no window, no notification and nothing opened outside. It
// prints one line per change to standard output and takes `rows`, `click`, `open <n>`, `session <n>`, `snooze <n>`,
// `start` (the button of the offline screen) and `answer click|snooze` (to the last notification) on standard input.
import AppKit
import UserNotifications
import WebKit

// MARK: - What it reads

// A field the app stops sending, or a kind it adds, must not blank the count: only the ids are required.
struct Item: Decodable {
    let kind: String?
    let ref: String?
    let id: String?
    let status: String?
    let title: String?
    let project: String?
    let tool: String?
    let roadmap: String?
    let task: String?
    let session: String?
    let openable: Bool?
}

struct Session: Decodable {
    let id: String
    let repo: String?
    let since: String?
}

struct Card: Decodable {
    let id: String
    let repo: String?
    let updatedAt: String?
    let sessions: [Session]

    enum CodingKeys: String, CodingKey { case id, repo, updatedAt, sessions }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        repo = try values.decodeIfPresent(String.self, forKey: .repo)
        updatedAt = try values.decodeIfPresent(String.self, forKey: .updatedAt)
        sessions = try values.decodeIfPresent([Session].self, forKey: .sessions) ?? []
    }
}

struct Board: Decodable {
    let needsYou: [Item]
    let cards: [Card]
    let loose: [Session]
}

struct Server: Decodable {
    let port: Int
    let token: String
    var origin: String { "http://127.0.0.1:\(port)" }
}

// app.json: how to start the server, written by the daemon next to server.json.
struct Launcher: Decodable {
    let node: String
    let script: String
}

// What a `notify` event names: ids as the board writes them, never a URL.
struct NoticeTarget: Decodable {
    var open: String?
    var task: String?
    var roadmap: String?
    var snooze: String?

    init(_ info: [AnyHashable: Any]) {
        open = info["open"] as? String
        task = info["task"] as? String
        roadmap = info["roadmap"] as? String
        snooze = info["snooze"] as? String
    }

    var info: [String: String] {
        ["open": open, "task": task, "roadmap": roadmap, "snooze": snooze].compactMapValues { $0 }
    }
}

struct Notice: Decodable {
    let id: String?
    let title: String?
    let subtitle: String?
    let body: String?
    let sound: Bool?
    let target: NoticeTarget?
}

struct Show: Decodable {
    let task: String?
    let roadmap: String?
}

// MARK: - What it says

// The app's words for the same items (src/ui/dom.js, NEED_WORDS and TOOLS).
let words = [
    "permission": "Pide permiso", "asked": "Te preguntó algo", "ready": "Listo para integrar",
    "changes asked": "Cambios pedidos", "blocked": "Bloqueada", "needs you": "Te espera",
    "check": "Falla un check", "question": "Pregunta abierta",
]
let tools = ["claude": "Claude Code", "cursor": "Cursor"]
let rowLimit = 5
// How long a launch waits for the answer to a notification before it shows its window, and a reopen for the app to
// come forward.
let settle = 0.7
// How long an answer to a notification waits for the server: a click can be what launched the app.
let connectWait = 10.0
// How long `fdeck app --no-open` may take.
let startWait = 30.0
// As JavaScript's encodeURIComponent: an id never adds a path, a query or a second fragment to the address.
let plainInRoute = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
// What the helper holds in memory while it reads: a server that sends more is not Flightdeck.
let streamLimit = 1_000_000
let boardLimit = 4_000_000
let contextLimit = 44

func word(_ item: Item) -> String {
    let kind = item.kind ?? ""
    let key = ["question", "check", "ready"].contains(kind) ? kind : item.status ?? kind
    return words[key] ?? key
}

// The web app's routes (ui/app.js): a task, a roadmap, or "" for the board.
func route(task: String?, roadmap: String?) -> String {
    func encoded(_ id: String) -> String { id.addingPercentEncoding(withAllowedCharacters: plainInRoute) ?? "" }
    if let task { return "#/t/" + encoded(task) }
    if let roadmap { return "#/r/" + encoded(roadmap) }
    return ""
}

func session(of item: Item, in board: Board) -> Session? {
    guard let id = item.session else { return nil }
    return (board.cards.flatMap(\.sessions) + board.loose).first { $0.id == id }
}

// "T-02 · acme-api": the task and where it is. A loose session has no task, so it says which agent it is.
func context(_ item: Item, _ board: Board) -> String {
    let card = board.cards.first { $0.id == item.roadmap }
    let place = session(of: item, in: board)?.repo ?? card?.repo ?? item.project ?? item.title
    let parts = [item.id, place, item.id == nil ? item.tool.map { tools[$0] ?? $0 } : nil]
    let text = parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    return text.count > contextLimit ? text.prefix(contextLimit - 1) + "…" : text
}

let isoWithFraction: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
}()
let isoPlain = ISO8601DateFormatter()

// As src/ui/dom.js says an age.
func age(_ iso: String?) -> String? {
    guard let iso, let date = isoWithFraction.date(from: iso) ?? isoPlain.date(from: iso) else { return nil }
    let minutes = Int(Date().timeIntervalSince(date) / 60)
    if minutes < 1 { return "ahora" }
    if minutes < 60 { return "\(minutes) min" }
    return minutes < 48 * 60 ? "\(minutes / 60) h" : "\(minutes / (24 * 60)) d"
}

// The mark in one colour (docs/design/brand/png/menubar-template@2x.png), here so the program is one file.
let markPNG = "iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAB0klEQVR4nMyYu0vDUBTGv9YHPmYfg+AkWIUiWFwUncTFxUFHEXQRfEyCg4iL/0AVXRydHMXFSbCLIC0ioghOglQdxE1Ea/0ON8WYPpK0yU1+8KNJetN7OCc3OU0UxQzSPXpGX2jeY5+N35Y5BqyTR0zbDXSTrtN66OGLbht+WwNK0REEg8w9Kht1xoENOofg6IbKVkoyFKdp6CtTOaRkCcnQFh1C8ERpTrLSj/DQJyV7pW0IB1kJKA/veadNhq6Iwh/k5jeNKvArIOGErsIlfgVUuOEm6T5c4GeGCixBZcsROgL6oTP02slgu7vzA32Cex4t+x90gl7Srkon2i37FboD74hBBdVaboCOkpm5o1M0V25ABCFDd4ZskYAqtZvL8J4xqFaj5Jy6eyC5qI/x1xgWYbfKaln2s5ZjnfQCqjtEtQFVyz3tNe03G8HE7U7UUTK5To/gIBhBR0C7dNLpYL8DklW66OYEvwKS61KykoRL/GxhG2kLXCIBSbvZgXCQlRVwhfCQCVtAaSlZD72BqnmQSBMXk2fKG/2k4wiWNXoaltcx51BdwL+n7qHxOQx9fZK0IfKyagHqz0DJjjFB56FaBbEd3iLvEm6h2tkDmjF/+QsAAP//sTEGBgAAAAZJREFUAwAu0W3rnU/CfgAAAABJRU5ErkJggg=="

// MARK: - The window

// What the window shows without a server: what happened, and the one thing to do about it.
final class OfflineView: NSView {
    let button = NSButton(title: "Iniciar Flightdeck", target: nil, action: nil)
    private let note = NSTextField(wrappingLabelWithString: "")

    init(target: AnyObject, action: Selector) {
        super.init(frame: .zero)
        let icon = NSImageView()
        icon.image = NSApp.applicationIconImage
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.setAccessibilityElement(false)
        let title = NSTextField(labelWithString: "Sin conexión con Flightdeck")
        title.font = .systemFont(ofSize: 17, weight: .semibold)
        button.target = target
        button.action = action
        button.bezelStyle = .rounded
        button.controlSize = .large
        button.keyEquivalent = "\r"
        // Full ink: the secondary grey is under 4.5:1 on a window. Selectable, so the command in it can be copied.
        note.font = .systemFont(ofSize: NSFont.systemFontSize)
        note.alignment = .center
        note.isSelectable = true
        note.isHidden = true
        for view in [icon, title, button, note] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
            view.centerXAnchor.constraint(equalTo: centerXAnchor).isActive = true
        }
        // The button holds its place: a note appears under it and moves nothing.
        NSLayoutConstraint.activate([
            button.centerYAnchor.constraint(equalTo: centerYAnchor, constant: 24),
            title.bottomAnchor.constraint(equalTo: button.topAnchor, constant: -20),
            icon.bottomAnchor.constraint(equalTo: title.topAnchor, constant: -12),
            icon.widthAnchor.constraint(equalToConstant: 72),
            icon.heightAnchor.constraint(equalToConstant: 72),
            note.topAnchor.constraint(equalTo: button.bottomAnchor, constant: 16),
            note.widthAnchor.constraint(equalToConstant: 380),
        ])
    }

    required init?(coder: NSCoder) { nil }

    func show(starting: Bool, note message: String?) {
        button.title = starting ? "Iniciando…" : "Iniciar Flightdeck"
        button.isEnabled = !starting
        note.stringValue = message ?? ""
        note.isHidden = message == nil
        if let message, let window {
            NSAccessibility.post(element: window, notification: .announcementRequested, userInfo: [
                .announcement: message, .priority: NSAccessibilityPriorityLevel.high.rawValue,
            ])
        }
    }
}

// One window with the web app in it. It exists only while it is open: closing it lets the page and its stream go,
// and takes the app out of the Dock.
final class MainWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    private let offline: OfflineView
    private let openExternal: (URL) -> Void
    private let loadFailed: () -> Void
    private var window: NSWindow?
    private var web: WKWebView?
    // The server that answered like the app; nil while there is none.
    private var origin: String?
    // An attempt to reach it failed since it last answered. Before the first one the window is blank, not "offline".
    private var down = false
    // Where the next load goes.
    private var wanted = ""
    private let blank = NSView()

    init(offline: OfflineView, openExternal: @escaping (URL) -> Void, loadFailed: @escaping () -> Void) {
        self.offline = offline
        self.openExternal = openExternal
        self.loadFailed = loadFailed
    }

    // `route` nil keeps the page that is there, or shows the board.
    func show(_ route: String?) {
        let window = self.window ?? makeWindow()
        if let route {
            wanted = route
            load()
        } else if web == nil {
            load()
        }
        fill()
        NSApp.setActivationPolicy(.regular)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // A server answered: the page is loaded again, since its token is that server's.
    func connected(_ origin: String) {
        self.origin = origin
        down = false
        offline.show(starting: false, note: nil)
        if window != nil { load() }
        fill()
    }

    func disconnected() {
        if let page = currentRoute() { wanted = page }
        origin = nil
        down = true
        dropWeb()
        fill()
    }

    private func currentRoute() -> String? {
        guard let url = web?.url, isOwn(url) else { return nil }
        return url.fragment.map { "#" + $0 } ?? ""
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        // The page has its own title: the name stays for the Window menu and Mission Control only.
        window.title = "Flightdeck"
        window.titleVisibility = .hidden
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 480, height: 420)
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("main")
        self.window = window
        return window
    }

    private func makeWeb() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // Only a click opens a window, and so only a click reaches the browser.
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.uiDelegate = self
        // A preview would load the address of a link here.
        web.allowsLinkPreview = false
        // Until its first page is there, the window's own background shows: no white flash in dark mode.
        web.alphaValue = 0
        return web
    }

    private func load() {
        guard let origin, let url = URL(string: origin + "/" + wanted) else { return }
        let web = self.web ?? makeWeb()
        self.web = web
        web.load(URLRequest(url: url))
    }

    private func dropWeb() {
        web?.stopLoading()
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.removeFromSuperview()
        web = nil
    }

    private func fill() {
        guard let window else { return }
        let view: NSView = down ? offline : web ?? blank
        guard window.contentView !== view else { return }
        window.contentView = view
        window.makeFirstResponder(down ? offline.button : view)
    }

    func windowWillClose(_ notification: Notification) {
        window?.contentView = NSView()
        window = nil
        dropWeb()
        wanted = ""
        NSApp.setActivationPolicy(.accessory)
    }

    // MARK: What the page may do

    private func isOwn(_ url: URL) -> Bool {
        guard let own = origin.flatMap(URL.init(string:)) else { return false }
        return url.scheme == own.scheme && url.host == own.host && url.port == own.port
    }

    // The view never leaves the server's origin. A link the user followed elsewhere goes to the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if isOwn(url) { return decisionHandler(.allow) }
        if action.targetFrame == nil || action.navigationType == .linkActivated { openExternal(url) }
        decisionHandler(.cancel)
    }

    // `window.open` comes straight here, without the policy above; a `target=_blank` link elsewhere was stopped there.
    // One of its own address stays in this view; there is never a second one.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        if isOwn(url) {
            webView.load(action.request)
        } else {
            openExternal(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.alphaValue = 1
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let failure = error as NSError
        // A load another one replaced, or one the policy above stopped, is not a failure.
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        // The stream starts over, and its `hello` loads the page again.
        loadFailed()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    // Without these a web view answers its page's dialogs by itself.
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        ask(message, buttons: ["Aceptar"]) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        ask(message, buttons: ["Aceptar", "Cancelar"], completionHandler)
    }

    private func ask(_ message: String, buttons: [String], _ done: @escaping (Bool) -> Void) {
        guard let window else { return done(false) }
        let alert = NSAlert()
        alert.messageText = message
        buttons.forEach { alert.addButton(withTitle: $0) }
        alert.beginSheetModal(for: window) { done($0 == .alertFirstButtonReturn) }
    }
}

// Closing the window, quitting, editing text and the usual window actions: nothing else.
func mainMenu() -> (menu: NSMenu, windows: NSMenu) {
    let menu = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
        let submenu = NSMenu(title: title)
        items.forEach { submenu.addItem($0) }
        let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        holder.submenu = submenu
        menu.addItem(holder)
        return submenu
    }
    // No target: each goes to whatever has the focus.
    func item(_ title: String, _ action: String, _ key: String, _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: NSSelectorFromString(action), keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        return item
    }
    _ = add("Flightdeck", [item("Salir de Flightdeck", "terminate:", "q")])
    _ = add("Edición", [
        item("Deshacer", "undo:", "z"), item("Rehacer", "redo:", "z", [.command, .shift]), .separator(),
        item("Cortar", "cut:", "x"), item("Copiar", "copy:", "c"), item("Pegar", "paste:", "v"),
        item("Seleccionar todo", "selectAll:", "a"),
    ])
    let windows = add("Ventana", [
        item("Cerrar", "performClose:", "w"), item("Minimizar", "performMiniaturize:", "m"),
        item("Zoom", "performZoom:", ""), .separator(), item("Traer todo al frente", "arrangeInFront:", ""),
    ])
    return (menu, windows)
}

// MARK: - The app

final class Flightdeck: NSObject, NSApplicationDelegate, URLSessionDataDelegate, UNUserNotificationCenterDelegate {
    private let home: String
    private let tracing: Bool
    private let background: Bool

    private var statusItem: NSStatusItem!
    // nil while the daemon's server cannot be read.
    private var board: Board?
    private var shown: String?

    private lazy var offline = OfflineView(target: self, action: #selector(startFlightdeck))
    private lazy var window = MainWindow(
        offline: offline,
        openExternal: { [unowned self] url in openExternal(url) },
        loadFailed: { [unowned self] in stream?.cancel() })

    // Its callbacks run on the main queue, so nothing here is shared between threads.
    private lazy var http: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        // The server is this Mac: no proxy has any business in between.
        configuration.connectionProxyDictionary = [:]
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForResource = 365 * 24 * 60 * 60
        return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    }()
    private var stream: URLSessionDataTask?
    private var buffer = Data()
    // The server the open stream is on. Read again for every connection: its port and token change with each start.
    // It is only taken once the stream has said `hello`, so the token goes nowhere that has not answered like the app.
    private var server: Server?
    private var candidate: Server?
    // A write that failed stays on the menu until one works: a beep alone is lost on a muted Mac.
    private var snoozeFailed = false
    private var openFailed = false
    private var retry = 1.0
    private var nextAttempt: DispatchWorkItem?
    private var reading = false
    private var readAgain = false
    // Answers to notifications that wait for a server, by the order they came in.
    private var waiting: [Int: () -> Void] = [:]
    private var waited = 0

    // This launch still owes its window: anything that shows one, or an answered notification, settles it.
    private var launching = false
    private var answeredAt: Date?
    private var noticesDenied = false
    private weak var deniedLine: NSMenuItem?
    private var lastNotice: Notice?
    private var starter: Process?

    init(home: String, tracing: Bool, background: Bool) {
        self.home = home
        self.tracing = tracing
        self.background = background
    }

    // The notification center's delegate has to be set before the launch ends, or the answer that launched the app
    // is lost. With --trace the center is never touched.
    func applicationWillFinishLaunching(_ notification: Notification) {
        let menus = mainMenu()
        NSApp.mainMenu = menus.menu
        NSApp.windowsMenu = menus.windows
        guard !tracing else { return }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories([UNNotificationCategory(
            identifier: "snoozable",
            actions: [UNNotificationAction(identifier: "snooze", title: "Posponer 1 hora", options: [])],
            intentIdentifiers: [])])
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        guard let button = statusItem.button else { exit(1) }
        if let data = Data(base64Encoded: markPNG), let mark = NSImage(data: data) {
            mark.size = NSSize(width: 18, height: 18)
            mark.isTemplate = true
            button.image = mark
        }
        button.imagePosition = .imageLeading
        button.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        button.target = self
        button.action = #selector(clicked)
        button.sendAction(on: [.leftMouseUp, .rightMouseDown])
        render()
        readAuthorization()
        connect()
        // Opened from the Finder or the Dock it shows its window; not when a notification is why it runs.
        if !background && notification.userInfo?[NSApplication.launchUserNotificationUserInfoKey] == nil {
            launching = true
            DispatchQueue.main.asyncAfter(deadline: .now() + settle) {
                if self.launching { self.showWindow(nil) }
            }
        }
        if tracing {
            followInput()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                guard let frame = button.window else { return self.trace("item frame none") }
                self.trace("item frame=\(NSStringFromRect(frame.frame)) visible=\(frame.isVisible) "
                    + "unoccluded=\(frame.occlusionState.contains(.visible))")
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    // The app opened again while it runs. A click on a notification reopens it too: that reopen is dropped. So is one
    // that leaves the app behind, as the daemon's `open -g` does.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        DispatchQueue.main.asyncAfter(deadline: .now() + settle) {
            if let answered = self.answeredAt, Date().timeIntervalSince(answered) < 2 {
                self.answeredAt = nil
            } else if NSApp.isActive {
                self.showWindow(nil)
            }
        }
        return false
    }

    private func trace(_ line: String) {
        guard tracing else { return }
        print("\(Int(Date().timeIntervalSince1970 * 1000)) \(line)")
        fflush(stdout)
    }

    private func beep() {
        trace("beep")
        NSSound.beep()
    }

    // Only the count, next to the mark. With nothing waiting, the mark alone.
    private func render() {
        let count = board?.needsYou.count
        let text = count.map { $0 == 0 ? "" : "\($0)" } ?? "–"
        statusItem.button?.title = text
        statusItem.button?.appearsDisabled = board == nil
        let says = count.map { $0 == 0 ? "nada te espera" : $0 == 1 ? "1 cosa te espera" : "\($0) cosas te esperan" }
            ?? "sin conexión"
        statusItem.button?.toolTip = "Flightdeck: \(says). Clic para abrir; clic derecho para ver la lista."
        statusItem.button?.setAccessibilityLabel("Flightdeck, \(says)")
        let line = count.map(String.init) ?? "-"
        if line != shown {
            shown = line
            trace("title=\(line)")
        }
    }

    // MARK: Menu

    @objc private func clicked() {
        let event = NSApp.currentEvent
        let wantsList = event?.type == .rightMouseDown
            || !(event?.modifierFlags.intersection([.control, .option]).isEmpty ?? true)
        if !wantsList {
            openTop()
            return
        }
        // A menu set on the item takes every click, so it is there only while it is open.
        statusItem.menu = menu()
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    private func entry(_ title: String, _ action: Selector?, _ value: Any? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = action == nil ? nil : self
        item.representedObject = value
        item.isEnabled = action != nil
        return item
    }

    // Built when it opens, so the ages are of that moment.
    private func menu() -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        if let board {
            for item in board.needsYou.prefix(rowLimit) {
                let row = NSMenuItem(title: "", action: nil, keyEquivalent: "")
                let title = NSMutableAttributedString(string: word(item), attributes: [.font: NSFont.menuFont(ofSize: 0)])
                let since = age(session(of: item, in: board)?.since
                    ?? board.cards.first { $0.id == item.roadmap }?.updatedAt)
                let rest = [context(item, board), since].compactMap { $0 }.joined(separator: " · ")
                title.append(NSAttributedString(string: "   \(rest)", attributes: [
                    .font: NSFont.menuFont(ofSize: 0), .foregroundColor: NSColor.secondaryLabelColor,
                ]))
                row.attributedTitle = title
                // A row with a submenu cannot also be clicked, so what it opens is the first thing in it.
                let actions = NSMenu()
                actions.autoenablesItems = false
                // A session's item opens that session; a task's, the task's.
                if item.openable == true, let id = item.session ?? item.task {
                    actions.addItem(entry("Abrir sesión", #selector(openSession(_:)), id))
                }
                actions.addItem(entry("Abrir", #selector(openItem(_:)), item))
                if let id = item.session ?? item.task ?? item.roadmap {
                    // A row with only a roadmap snoozes all of its items.
                    let wholeRoadmap = item.session == nil && item.task == nil
                    actions.addItem(entry(wholeRoadmap ? "Posponer 1 hora (toda la hoja de ruta)" : "Posponer 1 hora",
                                          #selector(snoozeItem(_:)), id))
                }
                row.submenu = actions
                menu.addItem(row)
            }
            let more = board.needsYou.count - rowLimit
            if more > 0 { menu.addItem(entry("\(more) más en el tablero", #selector(openBoard))) }
            if board.needsYou.isEmpty { menu.addItem(entry("Nada te espera", nil)) }
        } else {
            menu.addItem(entry("Sin conexión con Flightdeck", nil))
        }
        if openFailed { menu.addItem(entry("No se pudo abrir la sesión", nil)) }
        if snoozeFailed { menu.addItem(entry("No se pudo posponer", nil)) }
        // Always there, so that what Settings says now can still show it while the menu is open.
        let denied = entry("Avisos desactivados en Ajustes", nil)
        denied.isHidden = !noticesDenied
        menu.addItem(denied)
        deniedLine = denied
        readAuthorization()
        menu.addItem(.separator())
        menu.addItem(entry("Abrir Flightdeck", #selector(openBoard)))
        let quit = entry("Salir", #selector(NSApplication.terminate(_:)))
        quit.target = NSApp
        menu.addItem(quit)
        return menu
    }

    // MARK: Opening

    private func showWindow(_ page: String?) {
        launching = false
        trace("window \(page.flatMap { $0.isEmpty ? nil : $0 } ?? "/")")
        // Someone is looking: no reason to sit out the rest of a wait.
        connectNow()
        if !tracing { window.show(page) }
    }

    private func openTop() { showWindow(route(task: board?.needsYou.first?.task, roadmap: board?.needsYou.first?.roadmap)) }
    @objc private func openBoard() { showWindow("") }

    // An item with a task or a roadmap opens it. A loose session has no screen of its own: it opens the board.
    @objc private func openItem(_ sender: NSMenuItem) {
        let item = sender.representedObject as? Item
        showWindow(route(task: item?.task, roadmap: item?.roadmap))
    }

    @objc private func openSession(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        askToOpen(id) { opened in
            self.openFailed = !opened
            if !opened { self.beep() }
        }
    }

    // The app asks; the server decides what the id opens, and opens it.
    private func askToOpen(_ id: String, _ done: @escaping (Bool) -> Void) {
        post("/api/open", ["id": id]) { status in
            self.trace("open http \(status)")
            done(status == 200)
        }
    }

    // Only http and https leave the app, and only from a link in its own page.
    private func openExternal(_ url: URL) {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
        trace("open-url \(url.absoluteString)")
        if !tracing { NSWorkspace.shared.open(url) }
    }

    // MARK: Writes

    // One request per click, never repeated. The status, or 0 without an answer.
    private func post(_ path: String, _ body: [String: String], _ done: @escaping (Int) -> Void) {
        guard let server, let url = URL(string: server.origin + path) else { return done(0) }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue(server.origin, forHTTPHeaderField: "Origin")
        request.setValue(server.token, forHTTPHeaderField: "X-Flightdeck-Token")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        http.dataTask(with: request) { _, response, _ in
            done((response as? HTTPURLResponse)?.statusCode ?? 0)
        }.resume()
    }

    @objc private func snoozeItem(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String { snooze(id) }
    }

    private func snooze(_ id: String) {
        post("/api/snooze", ["id": id, "mode": "1h"]) { status in
            self.trace("snooze http \(status)")
            self.snoozeFailed = status != 200
            if status != 200 { self.beep() }
            self.readBoard()
        }
    }

    // MARK: Notifications

    private func readAuthorization() {
        guard !tracing else { return }
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let denied = settings.authorizationStatus == .denied
            DispatchQueue.main.async {
                self.noticesDenied = denied
                self.deniedLine?.isHidden = !denied
            }
        }
    }

    // The daemon decided that this is to be told; the app only shows it. Permission is asked with the first one.
    private func deliver(_ notice: Notice) {
        lastNotice = notice
        guard !tracing else { return }
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
            DispatchQueue.main.async { self.readAuthorization() }
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = notice.title ?? "Flightdeck"
            content.subtitle = notice.subtitle ?? ""
            content.body = notice.body ?? ""
            if notice.sound == true { content.sound = .default }
            content.userInfo = notice.target?.info ?? [:]
            if notice.target?.snooze != nil { content.categoryIdentifier = "snoozable" }
            let request = UNNotificationRequest(identifier: notice.id ?? UUID().uuidString, content: content, trigger: nil)
            center.add(request) { error in
                // The code only: the content is the user's.
                if let error = error as NSError? { NSLog("Flightdeck: notification not shown (%@ %ld)", error.domain, error.code) }
            }
        }
    }

    private enum Answer { case click, snooze }

    private func answer(_ given: Answer, _ target: NoticeTarget) {
        launching = false
        switch given {
        case .snooze:
            guard let id = target.snooze else { return }
            whenConnected { self.snooze(id) }
        case .click:
            let page = route(task: target.task, roadmap: target.roadmap)
            guard let id = target.open else { return showWindow(page) }
            whenConnected {
                self.askToOpen(id) { opened in
                    if !opened { self.showWindow(page) }
                }
            }
        }
    }

    // Runs once: with the server, or after `connectWait` without one, where its request fails as any other.
    private func whenConnected(_ run: @escaping () -> Void) {
        if server != nil { return run() }
        waited += 1
        let key = waited
        waiting[key] = run
        connectNow()
        DispatchQueue.main.asyncAfter(deadline: .now() + connectWait) { self.waiting.removeValue(forKey: key)?() }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        // With the window in front too.
        done([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler done: @escaping () -> Void) {
        let target = NoticeTarget(response.notification.request.content.userInfo)
        let action = response.actionIdentifier
        DispatchQueue.main.async {
            if action == UNNotificationDefaultActionIdentifier {
                self.answeredAt = Date()
                self.answer(.click, target)
            } else if action == "snooze" {
                self.answeredAt = Date()
                self.answer(.snooze, target)
            }
            done()
        }
    }

    // MARK: Starting the server

    // The button of the offline screen. app.json says how: `<node> <script> app --no-open`, for this data dir.
    @objc private func startFlightdeck() {
        guard starter == nil else { return }
        guard let data = FileManager.default.contents(atPath: home + "/app.json") else {
            return startFailed("No se puede iniciar desde acá: falta app.json, que Flightdeck escribe en su carpeta "
                + "de datos al arrancar. Corré «fdeck\u{00A0}app» en una terminal.")
        }
        guard let launcher = try? JSONDecoder().decode(Launcher.self, from: data),
              launcher.node.hasPrefix("/"), launcher.script.hasPrefix("/") else {
            return startFailed("No se puede iniciar desde acá: app.json no dice con qué. "
                + "Corré «fdeck\u{00A0}app» en una terminal.")
        }
        let gone = "No se pudo iniciar: ya no está lo que indica app.json. Corré «fdeck\u{00A0}app» en una terminal."
        guard FileManager.default.isExecutableFile(atPath: launcher.node),
              FileManager.default.fileExists(atPath: launcher.script) else { return startFailed(gone) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: launcher.node)
        process.arguments = [launcher.script, "app", "--no-open"]
        process.environment = ProcessInfo.processInfo.environment.merging(["FLIGHTDECK_HOME": home]) { $1 }
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { done in
            DispatchQueue.main.async {
                self.starter = nil
                self.trace("start exit \(done.terminationStatus)")
                if done.terminationStatus != 0 {
                    return self.startFailed("No se pudo iniciar Flightdeck. "
                        + "Corré «fdeck\u{00A0}app» en una terminal para ver por qué.")
                }
                self.offline.show(starting: false, note: nil)
                self.connectNow()
            }
        }
        do { try process.run() } catch { return startFailed(gone) }
        starter = process
        trace("start running")
        offline.show(starting: true, note: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + startWait) {
            if process.isRunning { process.terminate() }
        }
    }

    private func startFailed(_ message: String) {
        trace("start failed: \(message)")
        offline.show(starting: false, note: message)
        beep()
    }

    // MARK: The event stream

    private func connect() {
        nextAttempt = nil
        guard let found = FileManager.default.contents(atPath: home + "/server.json")
            .flatMap({ try? JSONDecoder().decode(Server.self, from: $0) }),
            let url = URL(string: found.origin + "/api/events") else { return reconnect() }
        candidate = found
        buffer = Data()
        // The server pings every 15 s: a stream quiet for 40 is dead.
        var request = URLRequest(url: url, timeoutInterval: 40)
        // Marks this stream as the app's: only such a stream is sent `notify` and `show`.
        request.setValue("app", forHTTPHeaderField: "X-Flightdeck-Client")
        stream = http.dataTask(with: request)
        stream?.resume()
    }

    private func reconnect() {
        board = nil
        server = nil
        candidate = nil
        render()
        if !tracing { window.disconnected() }
        let attempt = DispatchWorkItem { self.connect() }
        nextAttempt = attempt
        DispatchQueue.main.asyncAfter(deadline: .now() + retry, execute: attempt)
        retry = min(retry * 2, 15)
    }

    // Cuts a wait between attempts short. With a stream open or being opened there is nothing to do.
    private func connectNow() {
        guard stream == nil, let attempt = nextAttempt else { return }
        attempt.cancel()
        retry = 1
        connect()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        completionHandler((response as? HTTPURLResponse)?.statusCode == 200 ? .allow : .cancel)
    }

    // The token goes with a write, so nothing that answers may send it elsewhere.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    // Only the stream's data arrives here: the other requests take completion handlers.
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard dataTask === stream else { return }
        buffer.append(data)
        if buffer.count > streamLimit {
            // Its completion handler starts the stream over.
            stream?.cancel()
            return
        }
        var changed = false
        while let end = buffer.range(of: Data("\n\n".utf8)) {
            let frame = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self)
            buffer.removeSubrange(buffer.startIndex..<end.upperBound)
            let lines = frame.split(separator: "\n")
            func field(_ prefix: String) -> String? {
                lines.first { $0.hasPrefix(prefix) }.map { String($0.dropFirst(prefix.count)) }
            }
            // `session` events need no read of their own: a change that matters also says `board`.
            let name = field("event: ")
            if name == "hello" {
                if hello() { changed = true }
            } else if name == "board" {
                changed = true
            } else if server != nil, let text = field("data: ") {
                // Nothing is shown for a server that has not said `hello`.
                if name == "notify", let notice = try? JSONDecoder().decode(Notice.self, from: Data(text.utf8)) {
                    trace("notify \(text)")
                    deliver(notice)
                } else if name == "show", let show = try? JSONDecoder().decode(Show.self, from: Data(text.utf8)) {
                    showWindow(route(task: show.task, roadmap: show.roadmap))
                }
            }
        }
        if changed { readBoard() }
    }

    private func hello() -> Bool {
        guard let candidate else { return false }
        server = candidate
        offline.show(starting: false, note: nil)
        if !tracing { window.connected(candidate.origin) }
        let due = waiting.sorted { $0.key < $1.key }
        waiting = [:]
        due.forEach { $0.value() }
        return true
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard task === stream else { return }
        stream = nil
        reconnect()
    }

    // One read at a time; a change during it asks once more.
    private func readBoard() {
        if reading {
            readAgain = true
            return
        }
        guard let server, let url = URL(string: server.origin + "/api/board") else { return }
        reading = true
        http.dataTask(with: URLRequest(url: url, timeoutInterval: 15)) { data, response, _ in
            self.reading = false
            let read = (response as? HTTPURLResponse)?.statusCode == 200
                ? data.flatMap { $0.count <= boardLimit ? $0 : nil }.flatMap { try? JSONDecoder().decode(Board.self, from: $0) } : nil
            if let read, self.stream != nil {
                self.board = read
                self.retry = 1
                self.render()
            } else if read == nil {
                // Without a board the count would be a guess: start the stream over, which reads it again.
                self.stream?.cancel()
            }
            if self.readAgain {
                self.readAgain = false
                self.readBoard()
            }
        }.resume()
    }

    // MARK: Standard input (--trace)

    private func followInput() {
        Thread.detachNewThread {
            while let line = readLine() {
                DispatchQueue.main.async { self.command(line) }
            }
        }
    }

    // Goes through the menu's own items, as a click would: each is found by what it does, not by its place.
    private func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        let menu = menu()
        func run(_ row: Int, _ action: Selector) {
            guard row >= 0, row < menu.numberOfItems, let actions = menu.item(at: row)?.submenu,
                  let at = actions.items.firstIndex(where: { $0.action == action }) else { return trace("no such row") }
            actions.performActionForItem(at: at)
        }
        switch (parts.first, parts.count > 1 ? Int(parts[1]) : nil) {
        case ("rows", _):
            for item in menu.items where !item.isSeparatorItem && !item.isHidden {
                let title = item.attributedTitle?.string ?? item.title
                let actions = item.submenu?.items.map(\.title).joined(separator: ", ")
                trace("row \(title)" + (actions.map { " [\($0)]" } ?? (item.isEnabled ? "" : " (disabled)")))
            }
            trace("rows end")
        case ("click", _): openTop()
        case ("open", let row?): run(row, #selector(openItem(_:)))
        case ("session", let row?): run(row, #selector(openSession(_:)))
        case ("snooze", let row?): run(row, #selector(snoozeItem(_:)))
        case ("start", _): startFlightdeck()
        case ("answer", _):
            let given: Answer? = parts.last == "click" ? .click : parts.last == "snooze" ? .snooze : nil
            guard let given, let target = lastNotice?.target else { return trace("no notification to answer") }
            answer(given, target)
        default: trace("unknown command")
        }
    }
}

// MARK: - Start

var tracing = false
var background = false
var named: String?
var arguments = CommandLine.arguments.dropFirst().makeIterator()
while let argument = arguments.next() {
    if argument == "--trace" {
        tracing = true
    } else if argument == "--background" {
        background = true
    } else if argument == "--home" {
        named = arguments.next()
    }
}
let home = [ProcessInfo.processInfo.environment["FLIGHTDECK_HOME"], named]
    .compactMap { $0 }.first { !$0.isEmpty } ?? NSHomeDirectory() + "/.flightdeck"

let app = NSApplication.shared
let flightdeck = Flightdeck(home: home, tracing: tracing, background: background)
app.delegate = flightdeck
// No Dock icon until a window is open.
app.setActivationPolicy(.accessory)
NSWindow.allowsAutomaticWindowTabbing = false
app.run()
