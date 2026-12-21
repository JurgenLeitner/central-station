# Adding Gmail

Gmail connects with an **app password**: a separate 16-letter password that you make on Google's site for Central Station only. It takes about a minute per account and works for gmail.com and Google Workspace addresses (if the organisation allows it).

1. In Central Station choose **Add account > Gmail**. The steps below are also shown there.
2. Press **Open app passwords**, or go to [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords), and sign in with the Gmail account you want to add.
3. Type a name such as "Central Station" and press **Create**. Google shows 16 letters, once.
4. Enter your Gmail address, your name and those 16 letters in Central Station, with or without the spaces, and press **Connect**.

The servers and folders are set automatically. Repeat this for each Gmail account; there is no limit on the number of accounts.

## If it does not work

- **Google says app passwords are not available.** Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/twosv) first. App passwords are also not offered to accounts in Google's Advanced Protection Program or if a work or school administrator has turned them off. In those cases use [Google sign-in](#advanced-google-sign-in).
- **The app password is not accepted.** Your normal Google password does not work here. Make a new app password and paste all 16 letters.
- **It worked before and now asks again.** Changing your Google password cancels all app passwords. Make a new one and use **Sign in again**.

## Good to know

- An app password gives access to all mail in that account. Do not share it. Central Station stores it encrypted on your computer.
- To cancel it, remove "Central Station" on [the same page](https://myaccount.google.com/apppasswords).
- Gmail puts sent mail in Sent by itself, so Central Station does not save a second copy.
- Search looks in the subject, people and text. Gmail's own search terms (such as `has:attachment`) only work with Google sign-in.

## Advanced: Google sign-in

This is optional. Instead of an app password, Central Station can use Google's sign-in page and the Gmail API. Google only allows that with an OAuth client, and Central Station deliberately ships without one, so you need your own free Google Cloud project. You do this once; the same client works for every Gmail account.

Each step has a direct link. The links open the page for the project selected at the top of Google Cloud, so check its name there before you change anything.

### 1. Create a project

1. Open [New project](https://console.cloud.google.com/projectcreate) and sign in with any Google account.
2. Give it any name, for example "Central Station", and press **Create**.
3. When it is ready, make sure it is the selected project: its name shows at the top left, next to the Google Cloud logo. To switch, click that name and pick the project.

Already have a project? Skip this and select that one instead.

### 2. Turn on the Gmail API

1. Open the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) page.
2. Check the project name at the top, then press the blue **Enable** button. If it says **Manage**, it is on already.

Without the link: menu ☰ (top left) > **APIs & Services** > **Library**, search for **Gmail API** and open it.

### 3. Set up Google's sign-in screen

This is the **Google Auth Platform**. Without the links: menu ☰ > **APIs & Services** > **OAuth consent screen** leads to the same place. If Google shows **Get started** instead of these pages, press it and fill in the same details; the wizard asks for them in this order.

1. [Branding](https://console.cloud.google.com/auth/branding): app name (for example "Central Station"), your support e-mail and a developer contact e-mail. Save.
2. [Audience](https://console.cloud.google.com/auth/audience): user type **External**. Under **Test users** press **Add users** and add every Gmail address you will use.
3. [Data access](https://console.cloud.google.com/auth/scopes): press **Add or remove scopes**, paste `https://mail.google.com/` into **Manually add scopes**, press **Add to table**, then **Update** and **Save**. This scope lets Central Station delete messages for good and empty Trash.

### 4. Create the client

1. Open [Create client](https://console.cloud.google.com/auth/clients/create).
2. Application type: **Desktop app**. Name it anything. Press **Create**.
3. Copy the **Client ID** and **Client secret**. You can see them again later under [Clients](https://console.cloud.google.com/auth/clients).

In Central Station: **Add account > Gmail > Advanced (Google sign-in)** and paste both. They are stored encrypted on your computer. You can change or remove them in the same place.

### 5. Add the account

Press **Continue with Google**. Your browser opens Google's sign-in page; choose the account and allow access. On first sign-in Google shows a "Google hasn't verified this app" screen: choose **Advanced > Go to Central Station (unsafe)**. It is your own app. An account already added with an app password must be removed first.

### 6. Keep sign-ins from expiring

While the Google app is in **Testing**, Google ends every sign-in after 7 days and Central Station asks you to sign in again. To avoid that, open [Audience](https://console.cloud.google.com/auth/audience) and press **Publish app** (status **In production**). Google may keep that button greyed out until more of the **Branding** page is filled in. You do not need Google's verification for personal use. An unverified app can be used by up to 100 Google accounts.

To remove access completely, remove the account in Central Station and, if you like, remove the app at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).
