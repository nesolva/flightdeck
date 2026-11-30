// Flightdeck's menu-bar item: how many things wait on you, and the first five of them.
//
// The daemon starts it (src/daemon/menubar.mjs). It reads server.json from the data dir, follows /api/events and
// reads /api/board when the board changes. A click opens the app at the first item; a right or Control click shows
// the list. It opens things by running `fdeck app`, and the one thing it writes is a one-hour snooze.
//
// It leaves when its standard input closes, so it never outlives the daemon that started it.
//
//   fdeck-menubar --node <node> --script <bin/deck.mjs> [--trace]
//
// --trace prints one line per change to standard output and takes `rows`, `click`, `open <n>` and `snooze <n>` on
// standard input, to check it without a screen to look at.
import AppKit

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

// MARK: - What it says

// The app's words for the same items (src/ui/dom.js, NEED_WORDS and TOOLS).
let words = [
    "permission": "Pide permiso", "asked": "Te preguntó algo", "ready": "Listo para integrar",
    "changes asked": "Cambios pedidos", "blocked": "Bloqueada", "needs you": "Te espera",
    "check": "Falla un check", "question": "Pregunta abierta",
]
let tools = ["claude": "Claude Code", "cursor": "Cursor"]
let rowLimit = 5
// What the helper holds in memory while it reads: a server that sends more is not Flightdeck.
let streamLimit = 1_000_000
let boardLimit = 4_000_000
let contextLimit = 44

func word(_ item: Item) -> String {
    let kind = item.kind ?? ""
    let key = ["question", "check", "ready"].contains(kind) ? kind : item.status ?? kind
    return words[key] ?? key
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

// MARK: - The item

final class MenuBar: NSObject, NSApplicationDelegate, URLSessionDataDelegate {
    private let node: String?
    private let script: String?
    private let tracing: Bool
    private let home = ProcessInfo.processInfo.environment["FLIGHTDECK_HOME"].flatMap { $0.isEmpty ? nil : $0 }
        ?? NSHomeDirectory() + "/.flightdeck"

    private var statusItem: NSStatusItem!
    // nil while the daemon's server cannot be read.
    private var board: Board?
    private var shown: String?

    // Its callbacks run on the main queue, so nothing here is shared between threads.
    private lazy var http: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        // The server is this Mac: no proxy has any business in between.
        configuration.connectionProxyDictionary = [:]
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        // The server pings every 15 s: a stream quiet for this long is dead.
        configuration.timeoutIntervalForRequest = 40
        configuration.timeoutIntervalForResource = 365 * 24 * 60 * 60
        return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    }()
    private var stream: URLSessionDataTask?
    private var buffer = Data()
    // The server the open stream is on. Read again for every connection: its port and token change with each start.
    // It is only taken once the stream has said `hello`, so the token goes nowhere that has not answered like the app.
    private var server: Server?
    private var candidate: Server?
    // A snooze that failed stays on the menu until one works: a beep alone is lost on a muted Mac.
    private var snoozeFailed = false
    private var retry = 1.0
    private var reading = false
    private var readAgain = false

    init(node: String?, script: String?, tracing: Bool) {
        self.node = node
        self.script = script
        self.tracing = tracing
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
        connect()
        followInput()
        if tracing {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                guard let window = button.window else { return self.trace("window none") }
                self.trace("window frame=\(NSStringFromRect(window.frame)) visible=\(window.isVisible) "
                    + "unoccluded=\(window.occlusionState.contains(.visible))")
            }
        }
    }

    private func trace(_ line: String) {
        guard tracing else { return }
        print("\(Int(Date().timeIntervalSince1970 * 1000)) \(line)")
        fflush(stdout)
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
                // A row with a submenu cannot also be clicked, so opening is the first thing in it.
                let actions = NSMenu()
                actions.autoenablesItems = false
                actions.addItem(entry("Abrir", #selector(open(_:)), Target(item)))
                if let id = item.session ?? item.task ?? item.roadmap {
                    // A row with only a roadmap snoozes all of its items.
                    let wholeRoadmap = item.session == nil && item.task == nil
                    actions.addItem(entry(wholeRoadmap ? "Posponer 1 hora (toda la hoja de ruta)" : "Posponer 1 hora",
                                          #selector(snooze(_:)), id))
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
        if snoozeFailed { menu.addItem(entry("No se pudo posponer", nil)) }
        menu.addItem(.separator())
        menu.addItem(entry("Abrir Flightdeck", #selector(openBoard)))
        return menu
    }

    // MARK: Opening

    // An item with a task or a roadmap opens it. A loose session has no screen of its own: it opens the board.
    private final class Target: NSObject {
        let arguments: [String]
        init(_ item: Item?) {
            if let task = item?.task {
                arguments = ["--task", task]
            } else if let roadmap = item?.roadmap {
                arguments = ["--roadmap", roadmap]
            } else {
                arguments = []
            }
        }
    }

    private func openTop() { openApp(Target(board?.needsYou.first).arguments) }
    @objc private func openBoard() { openApp([]) }
    @objc private func open(_ sender: NSMenuItem) { openApp((sender.representedObject as? Target)?.arguments ?? []) }

    private func openApp(_ arguments: [String]) {
        trace(("open fdeck app " + arguments.joined(separator: " ")).trimmingCharacters(in: .whitespaces))
        guard let node, let script else { return NSSound.beep() }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script, "app"] + arguments
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { done in
            DispatchQueue.main.async {
                self.trace("open exit \(done.terminationStatus)")
                if done.terminationStatus != 0 { NSSound.beep() }
            }
        }
        do { try process.run() } catch { NSSound.beep() }
    }

    // MARK: Snooze

    @objc private func snooze(_ sender: NSMenuItem) {
        guard let server, let id = sender.representedObject as? String,
              let url = URL(string: server.origin + "/api/snooze") else {
            snoozeFailed = true
            return NSSound.beep()
        }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue(server.origin, forHTTPHeaderField: "Origin")
        request.setValue(server.token, forHTTPHeaderField: "X-Flightdeck-Token")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["id": id, "mode": "1h"])
        http.dataTask(with: request) { _, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            self.trace("snooze http \(status)")
            self.snoozeFailed = status != 200
            if status != 200 { NSSound.beep() }
            self.readBoard()
        }.resume()
    }

    // MARK: The event stream

    private func connect() {
        guard let found = FileManager.default.contents(atPath: home + "/server.json")
            .flatMap({ try? JSONDecoder().decode(Server.self, from: $0) }),
            let url = URL(string: found.origin + "/api/events") else { return reconnect() }
        candidate = found
        buffer = Data()
        stream = http.dataTask(with: url)
        stream?.resume()
    }

    private func reconnect() {
        board = nil
        server = nil
        candidate = nil
        render()
        DispatchQueue.main.asyncAfter(deadline: .now() + retry) { self.connect() }
        retry = min(retry * 2, 15)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        completionHandler((response as? HTTPURLResponse)?.statusCode == 200 ? .allow : .cancel)
    }

    // The token goes with a snooze, so nothing that answers may send it elsewhere.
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
            // `session` events need no read of their own: a change that matters also says `board`.
            let name = frame.split(separator: "\n").first { $0.hasPrefix("event: ") }?.dropFirst(7)
            if name == "hello" {
                server = candidate
                changed = true
            } else if name == "board" {
                changed = true
            }
        }
        if changed { readBoard() }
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

    // MARK: Standard input

    private func followInput() {
        Thread.detachNewThread {
            while let line = readLine() {
                if self.tracing { DispatchQueue.main.async { self.command(line) } }
            }
            exit(0)
        }
    }

    // Goes through the menu's own items, as a click would.
    private func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        let menu = menu()
        func run(_ row: Int, _ index: Int) {
            guard row >= 0, row < menu.numberOfItems, let actions = menu.item(at: row)?.submenu,
                  index < actions.numberOfItems else { return trace("no such row") }
            actions.performActionForItem(at: index)
        }
        switch (parts.first, parts.count > 1 ? Int(parts[1]) : nil) {
        case ("rows", _):
            for item in menu.items where !item.isSeparatorItem {
                let title = item.attributedTitle?.string ?? item.title
                let actions = item.submenu?.items.map(\.title).joined(separator: ", ")
                trace("row \(title)" + (actions.map { " [\($0)]" } ?? (item.isEnabled ? "" : " (disabled)")))
            }
            trace("rows end")
        case ("click", _): openTop()
        case ("open", let row?): run(row, 0)
        case ("snooze", let row?): run(row, 1)
        default: trace("unknown command")
        }
    }
}

// MARK: - Start

var options: [String: String] = [:]
var arguments = CommandLine.arguments.dropFirst().makeIterator()
var tracing = false
while let argument = arguments.next() {
    if argument == "--trace" {
        tracing = true
    } else if argument == "--node" || argument == "--script" {
        options[argument] = arguments.next()
    }
}

let app = NSApplication.shared
let menuBar = MenuBar(node: options["--node"], script: options["--script"], tracing: tracing)
app.delegate = menuBar
// No Dock icon and no menus of its own.
app.setActivationPolicy(.accessory)
app.run()
