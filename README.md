# Canoe Drop

Send files and folders straight from one Windows PC to another on the same network. No cloud, no account, nothing to install: one small `.exe` on each PC.

![Sending a folder of videos to another PC](docs/sending.png)

## Get it

1. Download `CanoeDrop.exe` from [Releases](../../releases/latest) on both PCs and open it.
2. Windows may say "Windows protected your PC", because the app is not signed. Choose **More info**, then **Run anyway**. Prefer not to? [Build it yourself](#build-and-test), it takes a few seconds.
3. When Windows asks about network access, choose **Allow**.

It needs Windows 10 (1903 or newer) or Windows 11, 64-bit, with Edge or Chrome for the window.

## Use it

1. The other PC appears on the left by itself. Click it.
2. Drop files or folders on the window.
3. The first time, both PCs show a code. Go on only if it is the same on both.

![The PC sending asks whether the other one shows the same code](docs/code.png)

![The PC receiving shows the code and asks whether to accept](docs/receiving.png)

**Always accept** stops the question for that PC. To undo it, right-click the PC in the list.

Files arrive in `Downloads\Canoe Drop`. Closing the window leaves the app in the tray so it can still receive; quit it from the tray icon. Keep the window open while sending.

If the other PC does not appear, use **Add by address** with the address at the bottom left of its window. Guest Wi-Fi often stops PCs from reaching each other.

## Speed

The network is nearly always the limit. When both a cable and Wi-Fi connect the two PCs, the cable is used. If both are on Wi-Fi, everything goes through the air twice, so a cable on either one helps a lot.

## Privacy and security

- Files go directly between the two PCs over an encrypted connection (TLS 1.2). The app's own code contacts nothing on the internet. Its window runs in Edge or Chrome, which may make background connections of their own.
- Each PC has its own certificate, made on first start. Once you have compared the code, the other PC is recognised by that certificate, not by its name. After five tries that nobody answers, new PCs have to wait ten minutes, so nobody can start over until the codes happen to match.
- Nobody can send you anything unless you accept it. A sender cannot write outside the folder made for that transfer.
- **While it runs, the app announces your PC's name to the local network**, so the other PC can find it. Anyone on that network can see the name and ask to send you something. On public Wi-Fi, quit it from the tray when you are done.
- Settings are in `%LOCALAPPDATA%\CanoeDrop`. Delete that folder to forget everything.

It has not been audited by anyone independent.

## How it works

| File | Role |
|---|---|
| `src/Program.cs` | start, tray icon, the window (Edge in app mode) and the local API it talks to |
| `src/Peers.cs` | finding PCs (UDP 48123), choosing the fastest link, connecting (TCP 48124) |
| `src/Transfers.cs` | sending and receiving: chunks of up to 8 MB on four connections, each confirmed, and resent if a connection drops |
| `src/Common.cs` | settings, this PC's identity, encrypted messages, the code, file name checks |
| `ui/` | the window |

Unfinished files stay in a hidden `.incoming` folder and are removed if a transfer fails.

## Build and test

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

This uses the C# compiler that is part of Windows and writes `dist\CanoeDrop.exe`.

`node test/run.js 320` runs copies of the app on one PC and sends real files between them (320 is the size of the big file in MB). It needs Node.js 18 or newer, and Git for Windows for one check.

## Licence and credits

The code is under the [MIT License](LICENSE). The font is [Inter](https://rsms.me/inter/), under the SIL Open Font License: `ui/Inter-OFL.txt`. Names and addresses in the pictures are made up.
