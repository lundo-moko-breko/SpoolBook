---
chapter: how-to
order: 150
title: How to add plug-ins
---

# Add plug-ins

A plug-in adds something to SpoolBook, like telling Home Assistant when a print ends, or a pack of filaments or Enchantments. Open **Hub Settings › Plug-ins** on the computer that runs SpoolBook.

## Install one

1. Click **Add plug-ins…**. Everything in this list was looked over before it was added.
2. Click **Look…** next to one. It shows what the plug-in asks to see, change and connect to, and why.
3. Untick what you don't want, then click **Install**.
4. Click its box to open it and fill in its settings.

**Install from a file…** is for a plug-in that isn't in the list. You can also double-click its `.sbplugin` file: SpoolBook opens and asks first. Nobody from SpoolBook has checked it, so only install one from someone you trust. If it replaces one you have, type its passwords again.

## What's in the box

- **On** turns it off and on. Its settings stay.
- **Settings** are its own. A plug-in with many can put them on tabs; **Save** saves all of them. Passwords are kept in this computer's keychain.
- **What it may do** lists all it can see, change and connect to, and when it last did. Untick a line to stop it.
- **Lately** shows what it did and what went wrong.
- **Update** appears when there's a newer version. SpoolBook asks you first if that one wants something new.
- **Remove…** asks whether to keep its settings for next time.

**Homebridge** and **Log forwarding** come with SpoolBook, so they can't be removed.

Four small ones are good examples to learn from: Print webhook, Weekly summary, Low filament list (a weekly message with the spools that are running low) and Print finished note (one line in the plug-in's log for each print that ends).

## Share your Enchantments

1. Open **Print setup › Enchantments** and click **Share…**. It lists the ones you made, and SpoolBook's own that you changed.
2. Tick the ones to share, name the set, and type the name people should see.
3. **Save a file…** makes a plug-in file for a friend. They add it with **Install from a file…**.
4. **Submit for everyone…** opens a public form on GitHub, filled in. You need a GitHub account. Once it's checked and published, everyone can find it under **Add plug-ins…**.

Changes you made for your own printers aren't included. Enchantments you get from others are under **Shared by others** on the same tab. Changing one makes a copy of your own.

## If it doesn't work

- **Needs setup:** fill in the setting it names.
- **Problem:** open the box and read the message. After three failed starts SpoolBook stops trying; turn it off and on to try again.
- **Withdrawn:** a problem was found with this plug-in, so SpoolBook turned it off. The box says why.

## Good to know

- Plug-ins run on this computer only, apart from SpoolBook itself. You can't manage them from a phone or a joined computer yet, and a computer's own plug-ins rest while it's connected to another Hub.
- SpoolBook gets the list from GitHub when you open it or install a file, and every 6 hours if you have a plug-in. Nothing about you is sent.
- Want to make one, or share yours? Read [Making plug-ins](https://github.com/lundo-moko-breko/SpoolBook/blob/main/docs/PLUGINS.md).
