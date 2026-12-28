---
chapter: how-to
order: 60
title: How to add plug-ins
---

# Add plug-ins

A plug-in adds something to SpoolBook, like telling Home Assistant when a print ends, or a pack of filaments. Open **Hub Settings › Plug-ins** on the computer that runs SpoolBook.

## Install one

1. Click **Add plug-ins…**. Everything in this list was looked over before it was added.
2. Click **Look…** next to one. It shows what the plug-in asks to see, change and connect to, and why.
3. Untick what you don't want, then click **Install**.
4. Click its box to open it and fill in its settings.

**Install from a file…** is for a plug-in that isn't in the list. Nobody from SpoolBook has checked it, so only install one from someone you trust.

## What's in the box

- **On** turns it off and on. Its settings stay.
- **Settings** are its own. Passwords are kept in this computer's keychain.
- **What it may do** lists all it can see, change and connect to, and when it last did. Untick a line to stop it.
- **Lately** shows what it did and what went wrong.
- **Update** appears when there's a newer version. SpoolBook asks you first if that one wants something new.
- **Remove…** asks whether to keep its settings for next time.

**Homebridge** and **Log forwarding** come with SpoolBook, so they can't be removed.

## If it doesn't work

- **Needs setup:** fill in the setting it names.
- **Problem:** open the box and read the message. After three failed starts SpoolBook stops trying; turn it off and on to try again.
- **Withdrawn:** a problem was found with this plug-in, so SpoolBook turned it off. The box says why.

## Good to know

- Plug-ins run on this computer only, apart from SpoolBook itself. You can't manage them from a phone yet.
- SpoolBook gets the list from GitHub when you open it, and once a day if you have a plug-in. Nothing about you is sent.
- Want to make one, or share yours? Read [Making plug-ins](https://github.com/lundo-moko-breko/SpoolBook/blob/main/docs/PLUGINS.md).
