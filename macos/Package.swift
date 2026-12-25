// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "IperTV",
	platforms: [.macOS(.v14)],
	dependencies: [
		.package(path: "../../svelte-appkit")
	],
	targets: [
		.systemLibrary(name: "CZlib"),
		// VLC's engine, put there by tools/fetch-vlckit.sh.
		.binaryTarget(name: "VLCKit", path: "vendor/VLCKit.xcframework"),
		.executableTarget(
			name: "IperTV",
			dependencies: ["CZlib", "VLCKit", .product(name: "SvelteAppKit", package: "svelte-appkit")],
			swiftSettings: [.swiftLanguageMode(.v5)]
		)
	]
)
