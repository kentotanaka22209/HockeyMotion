// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "HockeyMotionCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "HockeyMotionCore",
            targets: ["HockeyMotionCore"]
        ),
    ],
    targets: [
        .target(
            name: "HockeyMotionCore",
            path: "Sources/HockeyMotionCore"
        ),
        .testTarget(
            name: "HockeyMotionCoreTests",
            dependencies: ["HockeyMotionCore"],
            path: "Tests/HockeyMotionCoreTests"
        ),
    ]
)
