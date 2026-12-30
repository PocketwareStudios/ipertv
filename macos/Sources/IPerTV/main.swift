import AppKit
import SvelteAppKit

/// IPerTV: a window whose content is the Svelte bundle (dist/app.js, copied into the app by run.sh).
/// `--self-test <dir>` drives the app (src/selftest.ts), writes snapshots to <dir> and quits.
final class AppDelegate: NSObject, NSApplicationDelegate {
	private var window: NSWindow!
	private let host = SvelteHost()
	private let rowClicks = RowClicks()

	func applicationDidFinishLaunching(_ notification: Notification) {
		let arguments = CommandLine.arguments
		let testDir = arguments.firstIndex(of: "--self-test").flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }

		window = NSWindow(
			contentRect: NSRect(x: 0, y: 0, width: 1240, height: 780),
			styleMask: [.titled, .closable, .miniaturizable, .resizable],
			backing: .buffered, defer: false)
		window.title = "IPerTV"
		window.contentMinSize = NSSize(width: 1040, height: 600)
		window.center()
		if testDir == nil { window.setFrameAutosaveName("main") }
		window.contentView = host.view

		host.runtime.register(StorageModule())
		host.runtime.register(GuideModule())
		let sharing = SharingModule()
		host.runtime.register(sharing)
		host.runtime.register(PlayerModule(sharing: sharing))
		rowClicks.install(in: window)
		if testDir != nil { host.runtime.register(TestClicksModule()) }

		guard let url = Bundle.main.url(forResource: "app", withExtension: "js") else { fatalError("app.js not found: build with run.sh") }
		do {
			try host.load(contentsOf: url)
		} catch {
			fatalError("can't read \(url.path): \(error)")
		}
		window.makeKeyAndOrderFront(nil)
		NSApp.activate()

		if let testDir { host.runSelfTest(in: window, dir: URL(fileURLWithPath: testDir)) }
	}

	func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

/// The standard menus. Without an Edit menu, ⌘V doesn't work in text fields.
func mainMenu() -> NSMenu {
	let bar = NSMenu()
	func menu(_ title: String, _ items: [NSMenuItem]) {
		let entry = NSMenuItem()
		entry.submenu = NSMenu(title: title)
		items.forEach { entry.submenu!.addItem($0) }
		bar.addItem(entry)
	}
	func item(_ title: String, _ action: Selector, _ key: String, _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
		let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
		item.keyEquivalentModifierMask = modifiers
		return item
	}
	menu("IPerTV", [
		item("About IPerTV", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
		.separator(),
		item("Hide IPerTV", #selector(NSApplication.hide(_:)), "h"),
		item("Quit IPerTV", #selector(NSApplication.terminate(_:)), "q")
	])
	menu("Edit", [
		item("Undo", Selector(("undo:")), "z"),
		item("Redo", Selector(("redo:")), "z", [.command, .shift]),
		.separator(),
		item("Cut", #selector(NSText.cut(_:)), "x"),
		item("Copy", #selector(NSText.copy(_:)), "c"),
		item("Paste", #selector(NSText.paste(_:)), "v"),
		item("Select All", #selector(NSText.selectAll(_:)), "a")
	])
	menu("Window", [
		item("Close", #selector(NSWindow.performClose(_:)), "w"),
		item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
		item("Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
	])
	return bar
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.mainMenu = mainMenu()
app.setActivationPolicy(.regular)
app.run()
