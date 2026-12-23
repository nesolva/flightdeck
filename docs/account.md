# Your account

**There are no Flightdeck accounts yet.** Everything here is ready for when they open. Until then the app shows none of it,
`fdeck account` says so, and nothing is sent.

Flightdeck works in full without one. An account is for what needs a server: your plan, your team, and the features that will
use the cloud. Not having one turns nothing off.

## Sign up or in

In the app, **Sign in or sign up** at the bottom of the side bar. Choose Google, GitHub or your email: your browser opens, you
finish there, and Flightdeck goes on by itself. You never type a password in Flightdeck.

From a terminal:

```sh
fdeck account signup
fdeck account login
```

On a computer with no browser, such as a server, `fdeck account login --code` prints an address and a code. Open the address on
your phone or any other computer and enter the code. In the app it is **Use a code**. Only enter a code you have just asked for.

A sign-in that nobody finishes ends after ten minutes.

## See it

**Settings › Account** has your name, your plan and when it renews, your teams, and the computers where you are signed in. You
can sign any of them out from there. Changing your details, your plan or your payment happens on the web: **Manage** and
**Change** go there. `fdeck account` and `fdeck account devices` print the same.

## Sign out

**Settings › Account › Sign out**, or `fdeck account logout`. Your roadmaps, results and settings stay on this computer. If the
server cannot be reached you are signed out here all the same, and Flightdeck tells you to check on the web.

## What is sent

Only when you sign in, and only to the accounts server:

| When | What |
|---|---|
| Signing in or up | that it is Flightdeck, the language of the app, the way you chose, this computer's name and its system (`darwin`, `linux`, `win32`) |
| Once a day, when you open **Account** and when you run `fdeck account` | your session, to ask for your name, email, plan, teams and computers |
| Signing out, here or another computer | which session ends |

As with any site, the server sees your IP address. **Never sent:** your roadmaps, tasks, results, code, conversations, folder
or project names, how much you use Flightdeck, or your Claude, Codex or GitHub sign-in.

The session is in `~/.flightdeck/account.json`, which only your user can read. All of it is in
[`src/account/`](../src/account/), and [Accounts server](cloud-api.md) has each request.
