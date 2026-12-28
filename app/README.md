# iPhone 和安卓 App

App 里装的就是网站的完整版本（`dist/`），语音和动作识别文件都在安装包里。用 [Capacitor](https://capacitorjs.com) 打包，以后可以加入 Apple Watch 等原生功能。

`.github/workflows/app.yml` 在 GitHub 上编译：
- **android-test-app**：可以直接装到安卓手机的测试版。
- **iphone-screen / android-screen**：App 在模拟器里启动后的截图。

装到真 iPhone 或上架需要付费的苹果开发者账号；上架 Google Play 需要 Google Play 开发者账号。App 编号 `io.github.ryanwang688.kettlebell` 第一次上架后不能更改。

本地更新工程：在仓库根目录运行 `bash assemble.sh`，再到 `app/` 运行 `npm ci` 和 `npx cap sync`。
