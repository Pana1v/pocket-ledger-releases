# Install

## Android
1. Download `pocket-ledger.apk` on your phone and open it. Allow your browser to install apps if Android asks.
2. If Play Protect warns you, that is because the app is not from the Play Store. Choose to install anyway if you trust this source.
3. Open the app and enter what is in your bank now.
4. To have payments read from bank messages, tap **Let the app read bank messages** and turn on Pocket ledger in the list.
   - If the switch is greyed out, open the app's info page, tap the three dots and choose **Allow restricted settings**.
5. Allow notifications, so the app can ask what a payment was.
6. Tap **Keep it listening** and set the battery to **Unrestricted**. On Xiaomi, Oppo and Vivo, also turn on Autostart.

You can add **Add expense** to your quick settings panel to record something without opening the app first.

## Linux
```bash
cd ~/Downloads
sudo apt install ./pocket-ledger.deb
```
Open **Pocket ledger** from your applications. The desktop app does not read bank messages; it gets them from the sheet, through your phone.

## Updates
The apps look for a new version here when you open them, at most every six hours. You can also use **Accounts, settings icon, Check for updates**. Only updates signed with the app's own key are accepted, and if one does not start, the app goes back to the version you installed.

Some changes, such as how Android notifications are read, need a new file from this page. **Version 1.9 and older cannot find updates here: install 1.10 by hand once.** Installing over the old version keeps your data.
