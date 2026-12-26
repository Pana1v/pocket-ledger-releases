# Fix a problem

| What you see | What to do |
|---|---|
| No **Pocket ledger** menu in the sheet | Reload and wait ten seconds. If it is still missing, open **Extensions, Apps Script** from that sheet and check that the script is there and saved. The menu does not show in the Sheets phone app |
| "Sorry, an error has occurred" when opening Apps Script | You may be signed in to several Google accounts. Open the sheet in a private window with only its owner's account |
| "This script is not attached to a sheet" | Open the script from the sheet's **Extensions** menu, not from script.google.com |
| "Google refused" | **Deploy, Manage deployments, Edit**: set **Who has access** to **Anyone** |
| "There is no script at this address" | Copy the Web app URL from **Manage deployments** and connect again |
| "A different script answered" | Paste in the latest `sheet-script.js` and deploy a new version |
| "That phone key is not right" | The key was changed. Connect again from the sheet's menu |
| No question after a payment | Check notification access and set the battery to **Unrestricted**. Then look in Settings for messages left out |
| A balance is off | Open the account and enter the real balance. The app adds the difference |
| A tab was changed by mistake | In Google Sheets, use **File, Version history** and restore an earlier version |

Found something else? Open an issue here. **Leave out your connection line, balances and account numbers.**
