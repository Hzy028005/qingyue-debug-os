# 清约调试 OS

清约调试 OS 是一款面向 Windows 游戏玩家的轻量级电脑调校工具，界面参考小米澎湃 OS 风格。它把驱动推荐、电竞滤镜、系统优化、NVIDIA 预设和 CPU / 主板 / 显卡调校集中到一个应用里，让帧率与硬件性能调校更简单直接。

## 下载

前往 [Releases](https://github.com/Hzy028005/qingyue-debug-os/releases/latest) 下载最新版压缩包 `清约调试OS-v1.1.5-win64.zip`，解压后双击 `清约调试 OS.exe` 即可运行，无需安装。

> 建议右键「以管理员身份运行」，部分优化与预设写入需要管理员权限。请勿删除程序目录下的 `resources` 文件夹。

## 功能

- **驱动**：自动识别显卡型号与当前驱动，按显卡系列推荐适合《三角洲行动》的稳定版本，支持从 NVIDIA 官方 CDN 下载并调用安装器清洁安装，也支持内置 DDU 与本地安装包。
- **滤镜**：内置仿 FPS（卓威风格）、三角洲·暗部增强、三角洲·高亮竞技、护眼均衡，以及由「卓威 FPS1 · 满帧」ICC 曲线生成的精确 LUT 预设；支持调整亮度 / 对比度 / 伽马 / 色温并写入显卡，支持分享码与文件导入自定义预设。
- **优化**：一键优化游戏模式、Game Bar / DVR、HAGS、卓越性能电源计划、鼠标加速、系统透明动画、Xbox 服务、SysMain、搜索索引、网络与多媒体节流、三角洲进程优先级、临时文件清理等；另提供「一键精简系统」与「还原精简」，关闭诊断遥测、错误报告、离线地图、传真、远程注册表、Ndu 网络监控等非必要后台服务与计划任务，并自动备份原始状态；不包含关闭杀毒、超频等危险项，临时文件清理会跳过着色器缓存。
- **预设**：集成 NVIDIA Profile Inspector 三角洲专用预设（20 / 30 / 40 / 50 系与 K 模型 DLAA），以及多套「NPI 预设 + 滤镜 + 优化」组合方案；支持导入 `.nip` 预设。
- **CPU**：查看处理器、核心 / 线程、内存与虚拟化状态，提供 6 项 CPU / 平台优化，并可按显卡、CPU、主板一键套用推荐优化；只修改 Windows 电源计划与调度参数，不写 BIOS、不超频、不改电压。
- **设置**：开机启动、Windows 托盘图标、自动检查更新（内置本仓库作为更新源）、手动检查更新、自定义更新包下载位置；更新默认走加速线路（镜像优先、自动回退），支持 8 分片并发下载与 SHA-256 校验，安装完成后自动关闭更新窗口、清理安装包并重启，设置与自定义滤镜预设保存在 `%APPDATA%\清约调试 OS` 不会丢失；另提供「一对一精调」「问题反馈」「打赏作者」入口。

## 系统要求

- Windows 10 / 11 x64
- 显卡优化功能针对 NVIDIA 显卡；AMD / Intel 显卡会给出官方驱动指引，并跳过 NPI 相关预设

## 开发与打包

```powershell
npm install
npm start
```

重新打包（保持 `resources` 中的工具可直接执行，不使用 asar）：

```powershell
npx electron-packager . "清约调试 OS" --platform=win32 --arch=x64 --out=dist --asar=false --overwrite --icon=assets/icon.ico --prune=true
```

## 发布更新

1. 递增版本号：更新 `package.json` 的 `version`、`renderer/app.js` 的 `currentAppVersion`，必要时同步修改 `resources/update-config.json`。
2. 重新打包后，将 `dist/清约调试 OS-win32-x64` 内全部文件压缩为 `清约调试OS-vX.Y.Z-win64.zip`。
3. 在 GitHub 创建 Release，Tag 写成 `vX.Y.Z`，上传该 zip 作为附件并发布。
4. 应用会读取本仓库最新 Release 的 `tag_name` 与 Windows zip 附件，用户即可在设置里一键检查并安装更新。

## 声明

- 所有优化均可恢复，请在了解每项设置作用后再应用；因不同硬件、驱动与系统环境存在差异，不保证每台电脑都能获得相同提升。
- 本项目采用 MIT 许可证，详见 [LICENSE](LICENSE)。