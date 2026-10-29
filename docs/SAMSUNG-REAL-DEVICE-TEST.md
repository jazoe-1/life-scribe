# Samsung 真机验收记录

设备：Samsung Galaxy Note9（USB VID `04E8`, PID `6860`）  
主机：Windows，Wi-Fi 地址 `192.168.1.105`

## 当前状态

- Windows 已识别 Samsung USB Composite、Connectivity、Modem 和 MTP 设备，设备状态均为 OK。
- Google Platform Tools 37.0.1 已安装。
- `adb devices -l` 当前为空，说明手机还没有开启或授权 USB 调试。
- Expo LAN 开发服务器已启动：`http://192.168.1.105:8081`。
- 当前没有 Android SDK/JDK 完整构建链，因此尚未生成独立 APK；Expo Go 路径可以先做相机、录音和权限验收。

## 设备侧准备

在 Note9 上：

1. 设置 → 关于手机 → 软件信息 → 连续点击“版本号”开启开发者选项。
2. 设置 → 开发者选项 → 开启“USB 调试”。
3. 重新插拔 USB，解锁手机，并在 RSA 提示中允许此计算机。
4. 手机安装与 SDK/项目兼容的 Expo Go；或者后续安装 Android Studio 后使用 dev build。

主机侧检查：

```powershell
adb devices -l
```

设备显示为 `device` 后，优先运行：

```powershell
pnpm --filter @life/mobile start -- --lan
```

Expo Go 可手动打开 `exp://192.168.1.105:8081`。手机和电脑必须在同一局域网；Windows 防火墙需要允许 Node/Metro 的局域网访问。

## 真机检查顺序

- 首次相机授权：拒绝后重新进入设置，允许后拍照、预览、保存和丢弃。
- 录音：拒绝/允许、每 5 秒 checkpoint、切后台自动停止、恢复 pending 录音、保存/丢弃。
- 网络：断开 Wi-Fi 后本地记录仍可保存，恢复网络后再同步；不得把本地 fixture 当真实供应商通过。
- 通知：通知权限、声音/震动开关、只在有内容时、免打扰窗口。
- 恢复：锁屏/切后台/强制结束后重新打开，确认未提交素材仍在恢复页，不能重复提交同一任务。

独立 APK、系统级后台任务、锁屏准点通知和签名安装必须在 Android SDK/dev build 可用后继续验收；Expo Go 结果不能替代这些原生验收。

## 2026-10-29 physical mobile-web smoke

USB debugging and RSA authorization are complete. `adb devices -l` reports `SM-N960U1` (Android 10). `adb reverse tcp:8081 tcp:8081` exposed the LAN app to Samsung Internet at `http://127.0.0.1:8081/`.

Verified on the physical phone: open capture, enter text, save to Book, open Book, and reload with the record still present. Evidence: `.work/note9-unicode-real-data.json`, `.work/note9-real-reopen.json`, `.work/note9-real-reopen.png`.

Expo Go is not installed and there is no standalone APK yet, so native camera, audio, background/lock-screen notifications, and permission-dialog checks remain open.

## Expo Go SDK 56.0.4 native smoke

The official `Expo-Go-56.0.4.apk` was installed on the Note9. The first launch exposed an Expo Go incompatibility: importing `expo-notifications` threw the SDK 53+ remote-notification error. The app now lazy-loads that module and skips it in Expo Go; native development builds keep the notification path.

After the guard, Expo Go loaded the app. Camera permission, live preview, capture, and local photo save completed. Microphone permission, a short recording, stop, local audio save, and the Book audio card all completed. A longer first run exposed a released `AudioRecorder` during React cleanup; the recorder now treats a released object as already stopped, and the short save passes. Lock-screen/background behavior and standalone APK validation remain open.
