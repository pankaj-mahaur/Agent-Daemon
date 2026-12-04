---
name: preview-share
description: "Use when work must be seen running: start or reuse a local server, confirm it really serves the page, and prepare a shareable preview, printing the share step for the user to run."
---
# Preview and share: a link that really opens

What goes wrong here is small and repetitive: the port is taken, the server died while you were away, or the page behaves differently through a tunnel.

## When to use

- The user wants to look at work in a browser, on a phone, or show it to someone.
- A tunnel or a static bundle is needed for a reviewer or client.
- A dev server will not start, or may already be running somewhere.

## Procedure

1. **Check before starting.** Is a server for this project already running, and on which port? Find the listener by port, not by guessing. Reuse it if it is the right checkout; do not start a second one beside it.
2. **Port taken by something else:** say what holds it. Stop it only if you started it or the user says so; otherwise use another port and say which.
3. **Start it the project's way** (its own dev or preview script), in the background, and **confirm it really bound**: request the page and check the body, not just that the process started. A server that failed to bind while something else answers on the port will mislead you.
4. **Dev or production build?** Dev for iteration. For anything a reviewer will judge, or for performance, use the production build and say so.
5. **Prepare the share, but do not publish it:**
   - *Same network:* the machine's LAN address and port; the server must listen on all interfaces.
   - *Someone outside:* a tunnel or hosted preview. Print the command for the user to run, then ask them to open the link and click through the changed path. Animations, websockets, auth redirects and absolute URLs are what break through a tunnel.
   - *A hand-off file:* a static build zip. Unzip it into a clean folder and open it once before handing it over.
6. **Warn about exposure** before the user runs a public step: anyone with the URL can load the page, and it may serve seeded or real data, source maps, admin routes, API keys in client code, and whatever the dev server exposes. Prefer a production build, test data and an access-protected link.
7. **Give the link with its limits** in one line: which build, which branch, how long it will stay up, whether data is seeded or reset.
8. **Reset the database** only when asked, and say what was wiped.
9. **When done, clean up or declare.** Stop the servers you started, or list what is still up: process, port, link. Remind the user to close any public tunnel; never leave one running silently.

Example of what you print for the user (the tunnel tool is theirs to choose):

```print
<your tunnel or preview tool> http://localhost:<port>
```

## Anti-patterns

- "Server started" reported from the process, with the page never requested.
- A second dev server on a new port while the first holds the build folder.
- Handing over a tunnel link that was never opened.
- Killing a process by a name pattern and taking down something else.
- A public link left open overnight.
- Running the publish step yourself.
