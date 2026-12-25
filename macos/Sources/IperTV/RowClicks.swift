import AppKit
import SvelteAppKit

/// Makes a whole row or poster clickable. In svelte-appkit only a `button` gets clicks, so a click on
/// the logo, the text or the empty part of a row presses the row's first button. A row is a box whose
/// corner radius is `radius` (CLICK_RADIUS in src/lib/theme.ts): no other box uses that value.
final class RowClicks {
	static let radius: CGFloat = 9
	private var monitor: Any?
	private weak var pressed: NSView?

	func install(in window: NSWindow) {
		monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self, weak window] event in
			guard let self, let window, event.window === window else { return event }
			let row = Self.row(at: event.locationInWindow, in: window)
			if event.type == .leftMouseDown {
				pressed = row
			} else {
				if let row, row === pressed { Self.firstButton(in: row)?.performClick(nil) }
				pressed = nil
			}
			return event
		}
	}

	private static func row(at point: NSPoint, in window: NSWindow) -> NSView? {
		guard let content = window.contentView else { return nil }
		var view = content.hitTest(content.superview?.convert(point, from: nil) ?? point)
		while let current = view {
			// Real controls handle their own clicks. Labels are text fields too, but not editable.
			if current is NSButton || current is NSSlider || current is NSScroller || current is NSSwitch { return nil }
			if let field = current as? NSTextField, field.isEditable { return nil }
			if current is NSStackView, current.layer?.cornerRadius == radius { return current }
			view = current.superview
		}
		return nil
	}

	private static func firstButton(in view: NSView) -> NSButton? {
		for child in view.subviews {
			if let button = child as? NSButton { return button }
			if let button = firstButton(in: child) { return button }
		}
		return nil
	}
}

/// Self-test only: a real mouse click in the middle of the label (or image) that says `text`.
final class TestClicksModule: NativeModule {
	let name = "testclicks"
	private var host: ModuleHost?

	func attach(to host: ModuleHost) { self.host = host }

	func call(_ method: String, args: [Any], reply: ModuleReply) {
		guard let window = host?.window as? NSWindow, let content = window.contentView, let text = args.first as? String,
			  let view = Self.find(text, in: content) else { return reply.resolve(false) }
		let point = view.convert(NSPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil)
		for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
			if let event = NSEvent.mouseEvent(
				with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
				windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) {
				NSApp.postEvent(event, atStart: false)
			}
		}
		reply.resolve(true)
	}

	private static func find(_ text: String, in view: NSView) -> NSView? {
		if !(view is NSButton), (view as? NSTextField)?.stringValue == text || view.accessibilityLabel() == text { return view }
		return view.subviews.lazy.compactMap { find(text, in: $0) }.first
	}
}
