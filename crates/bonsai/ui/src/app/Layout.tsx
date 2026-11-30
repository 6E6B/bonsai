import { makeEventListener } from "@solid-primitives/event-listener"
import { useLocation, useNavigate } from "@solidjs/router"
import { isTauri } from "@tauri-apps/api/core"
import {
  createEffect,
  createSignal,
  ErrorBoundary,
  on,
  onCleanup,
  onMount,
  type ParentProps,
  Show,
  untrack,
} from "solid-js"
import { CopyLookDialog } from "~/features/avatar/CopyLookDialog"
import { NewChat } from "~/features/chat/NewChat"
import { CompareFriendsDialog } from "~/features/friends/CompareFriendsDialog"
import { HubDialogs } from "~/features/hub/Dialogs"
import { CommandPalette } from "~/features/palette/CommandPalette"
import { ActionsDialog } from "~/features/plugins/ActionsDialog"
import { AutomationDialog } from "~/features/plugins/AutomationDialog"
import { BudgetDialog } from "~/features/plugins/BudgetDialog"
import { InstallDialog } from "~/features/plugins/InstallDialog"
import { ViewDialog } from "~/features/plugins/ViewDialog"
import { ShortcutsDialog } from "~/features/shortcuts/ShortcutsDialog"
import { registerThemeCommands } from "~/features/themes/commands"
import { ImportDialog, useThemeDrop } from "~/features/themes/ImportDialog"
import { bookmarkFolders, bookmarkPath, findBookmark } from "~/lib/bookmarks"
import {
  commandContext,
  handle,
  loadCommands,
  run,
  runBackend,
  setConfirmer,
  shortcutListener,
} from "~/lib/commands/registry"
import { setClockFormat, setFormatLocale, setRelativeDates } from "~/lib/format"
import { noteDetails, noteVisit } from "~/lib/history"
import { registerHubCommands } from "~/lib/hub"
import { type BookmarkView, commands } from "~/lib/ipc/bindings"
import { ItemPreview, parseItemTarget } from "~/lib/item-preview"
import { WISHLIST } from "~/lib/market-category"
import { isPlaytimeRange, setPlaytimeView } from "~/lib/playtime"
import { describePath, nudgeScreen, screens } from "~/lib/screens"
import { playlists, refreshBookmarks, setDrawerState, shell, startSync, visibleBookmarks } from "~/lib/store"
import { promptToast, resetStreamerUi, revealFor, showFriends, showMessages, streamerHidden } from "~/lib/streamer"
import { activeTab, pathname, savedTabs, setTabDescriber, tabActions, tabLabel, tabs } from "~/lib/tabs"
import { shownBackground } from "~/lib/theme"
import { dismissToast, type PromptOptions, setRedacting, showToast, useConfirm, useDialog, usePrompt } from "~/lib/ui"
import { useUpdateToasts } from "~/lib/update-view"
import { useUpdates } from "~/lib/updates"
import { withParams } from "~/lib/url-params"
import { registerWikiCommands } from "~/lib/wiki-panels"
import { stepZoom } from "~/lib/zoom"
import { useAppearance } from "./appearance"
import { useWindowFrame } from "./frame"
import { ScreenError } from "./ScreenError"
import { AccountRail } from "./shell/AccountRail"
import { AddAccount, type AddMode } from "./shell/AddAccount"
import { ApproveCode } from "./shell/ApproveCode"
import { Backdrop } from "./shell/Backdrop"
import { ChallengeDialog } from "./shell/ChallengeDialog"
import { DiscordDialog } from "./shell/DiscordDialog"
import { Drawer } from "./shell/Drawer"
import { allowedWhileModerated, ModerationDialog } from "./shell/ModerationDialog"
import { PinForm } from "./shell/PinForm"
import { ChangePasswordForm, PasswordForm, SecurityDialog } from "./shell/SecurityForms"
import { ShellAlerts } from "./shell/ShellAlerts"
import { Sidebar } from "./shell/Sidebar"
import { StatusBar } from "./shell/StatusBar"
import { TabBar } from "./shell/TabBar"
import { TitleBar } from "./shell/TitleBar"
import { TopBar, TopSearch } from "./shell/TopBar"
import { VaultForm } from "./shell/VaultForm"

/**
 * The window:
 *
 *   title bar (app name, command bar, notifications, drawer toggle, window controls)
 *   rail | sidebar | tab strip
 *        |         | page    | drawer
 *   status bar
 *
 * It owns the commands that only change UI state: navigation, tabs, panels, zoom, theme.
 */
/** Below this window width (CSS px at zoom 1) the sidebar starts collapsed, until the user
 * toggles it. The right drawer starts open unless its saved preference closes it. */
const NARROW = 1280
/** Screens with their own side panel. In `auto` mode the sidebar is icons there, so the two
 * panels don't take a third of the window. */
const OWN_PANEL = ["/marketplace", "/inventory", "/settings"]
const hasOwnPanel = (path: string) => OWN_PANEL.some((p) => path === p || path.startsWith(`${p}/`))
/** The page keeps at least this much width (CSS px) beside the drawer; every screen fits from
 * here (Avatar is the widest). With less, the drawer steps aside without changing its saved
 * preference, and its toggle shows it over the page instead. */
const PAGE_MIN = 720
/** The drawer's width (`w-72`). */
const DRAWER_W = 288

export function Layout(props: ParentProps) {
  useUpdates()
  useUpdateToasts()
  setTabDescriber(describePath)
  const navigate = useNavigate()
  const location = useLocation()
  const dialog = useDialog()
  setConfirmer(useConfirm())
  const prompt = usePrompt()
  const [width, setWidth] = createSignal(window.innerWidth)
  makeEventListener(window, "resize", () => setWidth(window.innerWidth))
  const zoom = () => shell.uiScale || 1
  /** The item Ctrl+click or `market.preview` shows beside the page. */
  const [preview, setPreview] = createSignal<{ id: number; bundle: boolean } | null>(null)
  const compact = () => {
    const mode = shell.look.sidebarMode
    if (mode === "auto") return width() / zoom() < NARROW || hasOwnPanel(location.pathname)
    return mode === "collapsed"
  }
  const drawer = () => shell.look.drawer
  /** Width of the column holding the page and drawer, kept by a ResizeObserver. */
  const [columnWidth, setColumnWidth] = createSignal(Number.POSITIVE_INFINITY)
  const roomy = () => columnWidth() - DRAWER_W >= PAGE_MIN
  /** Without room, the drawer shows over the page only while toggled on. Not saved. */
  const [peek, setPeek] = createSignal(false)
  createEffect(() => {
    if (roomy()) setPeek(false)
  })
  const drawerShown = () => (roomy() ? drawer() : peek())

  const here = () => location.pathname + location.search
  // True while a Ctrl+click is being handled, so commands that open a place open it in a
  // background tab instead. Cleared after the click finishes dispatching.
  let background = false
  makeEventListener(
    window,
    "click",
    (e) => {
      background = e.ctrlKey || e.metaKey
      if (background) setTimeout(() => (background = false))
    },
    { capture: true },
  )
  const visitPath = (path: string) => {
    if (background) tabActions.open(path, { background: true })
    else navigate(path)
  }
  const go = (path: string) => () => visitPath(path)
  const open = (prefix: string) => (arg: string | null) => {
    if (arg) visitPath(`${prefix}/${arg}`)
  }
  /** Zoom is a setting (`ui_scale`), so it is saved and the command bar can set it. */
  const setZoom = (z: number) => runBackend("settings.set", `ui_scale ${Math.round(z * 100)}`)
  const zoomBy = (by: 1 | -1) => setZoom(stepZoom(zoom(), by))
  const syncTab = () => {
    const t = activeTab(tabs)
    if (t && t.path !== here()) navigate(t.path)
  }
  /** A tab command: runs `f` on the tab in `arg` (the active one when null), then shows
   * whichever tab is active. */
  const onTab = (f: (key?: string) => void) => (arg: string | null) => {
    f(arg ?? undefined)
    syncTab()
  }

  /** `user.nickname` and `user.note`: "<user> <text>" saves at once. Otherwise ask, starting
   * from the user on the page and what is saved now. */
  const editAbout = (which: "nickname" | "note") => async (arg: string | null) => {
    const id = `user.${which}`
    const raw = arg?.trim() ?? ""
    if (/\s/.test(raw)) return void runBackend(id, raw)
    let who = raw || /^user:(\d+)$/.exec(commandContext() ?? "")?.[1] || ""
    if (!who) who = (await prompt({ title: "Whose?", label: "Username or ID", submit: "Next" })) ?? ""
    if (!who) return
    const n = Number(who)
    const now = Number.isSafeInteger(n) && n > 0 ? await commands.userNote(n) : null
    const nickname = which === "nickname"
    const text = await prompt({
      title: nickname ? "Nickname" : "Note",
      label: nickname ? "What you call them. Only you see it." : "A note only you see",
      initial: now?.[which] ?? "",
      submit: "Save",
      allowEmpty: true,
      maxLength: nickname ? 32 : 500,
    })
    if (text !== null) void runBackend(id, `${who} ${text}`)
  }

  /** `playlist.new` and `playlist.rename`: ask for the name unless the argument has it. */
  const newPlaylist = async (arg: string | null) => {
    const name =
      arg?.trim() || (await prompt({ title: "New playlist", label: "Name", submit: "Create", maxLength: 60 }))
    if (name) void runBackend("playlist.new", name)
  }
  const renamePlaylist = async (arg: string | null) => {
    const raw = arg?.trim() || /^playlist:(\d+)$/.exec(commandContext() ?? "")?.[1] || ""
    if (/\s/.test(raw)) return void runBackend("playlist.rename", raw)
    const list = playlists.lists.find((p) => String(p.id) === raw)
    if (!list) return void showToast("Pick a playlist first.")
    const name = await prompt({
      title: "Rename playlist",
      label: "Name",
      initial: list.name,
      submit: "Rename",
      maxLength: 60,
    })
    if (name) void runBackend("playlist.rename", `${raw} ${name}`)
  }

  const toggleBookmark = async (arg: string | null) => {
    const path = arg ? bookmarkPath(arg) : here()
    if (!path) return void showToast("Choose a page to bookmark.")
    const account = shell.active
    const existed = findBookmark(visibleBookmarks(), path)
    const title =
      tabs.titles[pathname(path)] ??
      (path === here() && !/^\/(games|users|catalog|bundles|passes|communities)\//.test(path)
        ? tabLabel(path).title
        : "")
    if (!(await runBackend("bookmark.toggle", JSON.stringify({ path, title, fallback: tabLabel(path).title })))) return
    await refreshBookmarks()
    if (existed || shell.active !== account) return
    const added = findBookmark(visibleBookmarks(), path)
    if (added)
      showToast({
        title: "Bookmarked",
        actions: [
          {
            label: "Undo",
            onClick: () => {
              if (shell.active === account) void run("bookmark.remove", String(added.id))
            },
          },
          {
            label: "Rename",
            onClick: () => {
              if (shell.active === account) void run("bookmark.rename", String(added.id))
            },
          },
        ],
      })
  }
  const renameBookmark = async (arg: string | null) => {
    const raw = arg?.trim() ?? ""
    if (/\s/.test(raw)) return void runBackend("bookmark.rename", raw)
    const b = visibleBookmarks().find((b) => String(b.id) === raw)
    if (!b) return void showToast("Choose a bookmark first.")
    const account = shell.active
    const title = await prompt({
      title: "Rename bookmark",
      label: "Name",
      initial: b.title,
      submit: "Rename",
      maxLength: 120,
    })
    if (title && shell.active === account) void runBackend("bookmark.rename", `${b.id} ${title}`)
  }

  /** `id text` goes straight to the backend; a bare id asks for the text first. */
  const editBookmark = (id: string, ask: (b: BookmarkView) => PromptOptions) => async (arg: string | null) => {
    const raw = arg?.trimStart() ?? ""
    // "id " (trailing space) clears the value without asking.
    if (/^\S+\s/.test(raw)) return void runBackend(id, raw)
    const b = visibleBookmarks().find((b) => String(b.id) === raw.trim())
    if (!b) return void showToast("Choose a bookmark first.")
    const account = shell.active
    const text = await prompt(ask(b))
    if (text !== null && shell.active === account) void runBackend(id, `${b.id} ${text}`)
  }
  const folderBookmark = editBookmark("bookmark.folder", (b) => {
    const folders = bookmarkFolders(visibleBookmarks())
    return {
      title: "Move to folder",
      label: "Folder",
      initial: b.folder,
      placeholder: folders.length ? folders.slice(0, 3).join(", ") : "New folder name",
      submit: "Move",
      allowEmpty: true,
      maxLength: 40,
    }
  })
  const tagBookmark = editBookmark("bookmark.tag", (b) => ({
    title: "Tag bookmark",
    label: "Tags, separated by commas",
    initial: b.tags.join(", "),
    submit: "Save",
    allowEmpty: true,
    maxLength: 240,
  }))
  const renameBookmarkFolder = async (arg: string | null) => {
    const raw = arg?.trim() ?? ""
    if (raw.startsWith("{")) return void runBackend("bookmark.folder_rename", raw)
    if (!bookmarkFolders(visibleBookmarks()).includes(raw)) return void showToast("Choose a folder first.")
    const account = shell.active
    const to = await prompt({ title: "Rename folder", label: "Name", initial: raw, submit: "Rename", maxLength: 40 })
    if (to && shell.active === account) void runBackend("bookmark.folder_rename", JSON.stringify({ from: raw, to }))
  }

  const addAccount = (mode: AddMode, title: string) => () =>
    dialog.show(() => <AddAccount mode={mode} onDone={() => dialog.close()} />, { title, size: "sm" })

  const off = [
    handle("app.check_updates", () => {
      visitPath("/settings/desktop/updates")
      void runBackend("app.check_updates")
    }),
    handle("vault.enable", () =>
      dialog.show(() => <VaultForm action="enable" onDone={() => dialog.close()} />, {
        title: "Protect all accounts",
        size: "sm",
      }),
    ),
    handle("vault.unlock", () =>
      dialog.show(() => <VaultForm action="unlock" onDone={() => dialog.close()} />, {
        title: "Unlock Bonsai",
        size: "sm",
      }),
    ),
    handle("vault.change", () =>
      dialog.show(() => <VaultForm action="change" onDone={() => dialog.close()} />, {
        title: "Change Bonsai PIN",
        size: "sm",
      }),
    ),
    handle("vault.disable", () =>
      dialog.show(() => <VaultForm action="disable" onDone={() => dialog.close()} />, {
        title: "Turn off PIN protection",
        size: "sm",
      }),
    ),
    handle("help.discord", () =>
      dialog.show(() => <DiscordDialog />, {
        title: "Bonsai Discord",
        size: "sm",
      }),
    ),
    handle("account.add", addAccount("choose", "Add account")),
    handle("account.replace_cookie", addAccount("paste", "Paste a new cookie")),
    // The dialog starts the backend side (code polling, the sign-in window) and stops it on close.
    handle("account.quick_sign_in", addAccount("quick", "Quick sign-in")),
    handle("account.sign_in_browser", addAccount("browser", "Sign in with Roblox")),
    handle("account.approve_code", (arg, asAccount) => {
      // The attempt to cancel if the dialog closes before it is approved.
      let seq: number | undefined
      dialog.show(
        () => (
          <ApproveCode
            account={asAccount ?? shell.active}
            initial={arg ?? undefined}
            onSeq={(s) => (seq = s)}
            onDone={() => dialog.close()}
          />
        ),
        {
          title: "Sign in another device",
          size: "sm",
          onClose: () => seq !== undefined && void commands.approveClose(seq),
        },
      )
    }),
    handle("account.unlock_pin", () =>
      dialog.show(() => <PinForm onDone={() => dialog.close()} />, { title: "Unlock account PIN", size: "sm" }),
    ),
    handle("security.change_password", () =>
      dialog.show(() => <ChangePasswordForm onDone={() => dialog.close()} />, { title: "Change password", size: "sm" }),
    ),
    ...(
      [
        ["security.email_codes_on", "Turn on email codes", "email", true, "Turn on"],
        ["security.email_codes_off", "Turn off email codes", "email", false, "Turn off"],
        ["security.authenticator_off", "Turn off authenticator app codes", "authenticator", false, "Turn off"],
      ] as const
    ).map(([id, title, source, on, confirm]) =>
      handle(id, () =>
        dialog.show(
          () => (
            <PasswordForm
              description="Roblox asks for it before changing two-step verification."
              confirm={confirm}
              danger={!on}
              submit={(pw) => commands.securitySet(source, on, pw)}
              onDone={() => dialog.close()}
            />
          ),
          { title, size: "sm" },
        ),
      ),
    ),
    ...(
      [
        ["security.authenticator_on", "authenticator"],
        ["security.recovery_codes", "recoveryCodes"],
      ] as const
    ).map(([id, task]) =>
      handle(id, async () => {
        const r = await commands.securityOpen(task)
        if (r.status === "error") showToast({ title: r.error, variant: "error" })
      }),
    ),
    ...screens.filter((s) => s.command !== "nav.settings").map((s) => handle(s.command, go(s.path))),
    handle("nav.settings", (section) => visitPath(section ? `/settings/${section}` : "/settings")),
    handle("plugins.activity", () => visitPath("/settings/plugins/activity")),
    // The order is saved in bonsai-core; the groups that bound a move live in `screens`.
    ...([-1, 1] as const).map((by) =>
      handle(by < 0 ? "view.sidebar_up" : "view.sidebar_down", (arg) => {
        const order = arg ? nudgeScreen(screens, shell.sidebar, arg.trim(), by) : null
        if (order) void runBackend("view.sidebar_order", order.join(" "))
      }),
    ),
    handle("nav.profile", () => shell.active !== null && visitPath(`/users/${shell.active}`)),
    handle("user.open", open("/users")),
    ...(["friends", "followers", "following"] as const).map((list) =>
      handle(`user.${list}`, (who) => {
        if (who?.trim()) visitPath(`/users/${who.trim()}?tab=connections&list=${list}`)
      }),
    ),
    handle("game.open", open("/games")),
    handle("market.open", (arg) => {
      const t = arg?.trim() ?? ""
      if (t.startsWith("bundle:")) visitPath(`/bundles/${t.slice(7)}`)
      else if (t.startsWith("pass:")) visitPath(`/passes/${t.slice(5)}`)
      else if (t) visitPath(`/catalog/${t.replace(/^item:/, "")}`)
    }),
    handle("market.preview", (arg) => {
      const t = parseItemTarget(arg)
      if (t) setPreview(t)
      else showToast("Preview takes an item ID, item:<id> or bundle:<id>")
    }),
    handle("market.search", (q) => {
      // Searching keeps the category and filters, but the wishlist has no search box.
      const wishlist = new URLSearchParams(location.search).get("cat") === WISHLIST
      navigate(withParams(location, "/marketplace", { q: q?.trim() || null, ...(wishlist ? { cat: null } : {}) }))
    }),
    handle("avatar.search", (q) => navigate(withParams(location, "/avatar", { find: q?.trim() || null }))),
    handle("market.category", (c) => navigate(withParams(location, "/marketplace", { cat: c?.trim() || null }))),
    handle("streamer.reveal", () => {
      if (!shell.streamer.on) return void showToast("Streamer mode is off.")
      revealFor()
    }),
    handle("streamer.show_friends", () => {
      if (!shell.streamer.on) return void showToast("Streamer mode is off.")
      showFriends()
    }),
    handle("streamer.show_messages", () => {
      // Only a hidden screen is unhidden, so turning streamer mode on later still hides it.
      if (shell.streamer.on) showMessages()
      visitPath("/messages")
    }),
    handle("user.nickname", editAbout("nickname")),
    handle("user.note", editAbout("note")),
    handle("bookmark.toggle", toggleBookmark),
    handle("bookmark.rename", renameBookmark),
    handle("bookmark.folder", folderBookmark),
    handle("bookmark.tag", tagBookmark),
    handle("bookmark.folder_rename", renameBookmarkFolder),
    handle("bookmark.open", async (arg) => {
      const b = visibleBookmarks().find((b) => String(b.id) === arg)
      const account = shell.active
      const inBackground = background
      if (b && (await runBackend("bookmark.open", arg)) && shell.active === account) {
        if (inBackground) tabActions.open(b.path, { background: true })
        else visitPath(b.path)
      }
    }),
    handle("view.bookmarks", () => {
      setDrawerState("tab", "bookmarks")
      if (!roomy()) setPeek(true)
      else if (!drawer()) void runBackend("settings.set", "drawer on")
    }),
    handle("playlist.new", newPlaylist),
    handle("playlist.rename", renamePlaylist),
    handle("playlist.open", open("/playlists")),
    handle("playtime.range", (r) => {
      const range = r?.trim() ?? ""
      if (isPlaytimeRange(range)) setPlaytimeView("range", range)
      visitPath("/playtime")
    }),
    handle("search.open", (q) => {
      const t = q?.trim() ?? ""
      if (t) void runBackend("search.open", t)
      visitPath(t ? `/search?q=${encodeURIComponent(t)}` : "/search")
    }),
    handle("user.message", async (who) => {
      if (await runBackend("user.message", who)) navigate("/chat")
    }),
    handle("message.reply", async (id) => {
      if (await runBackend("message.reply", id)) navigate("/chat")
    }),
    handle("chat.new_group", () =>
      dialog.show(
        () => (
          <NewChat
            onDone={(started) => {
              dialog.close()
              if (started) navigate("/chat")
            }}
          />
        ),
        { title: "New chat", size: "md" },
      ),
    ),
    handle("trade.new", async (who) => {
      if (await runBackend("trade.new", who)) navigate("/trades")
    }),
    handle("trade.counter", async (id) => {
      if (await runBackend("trade.counter", id)) navigate("/trades")
    }),
    handle("inventory.view", (who) =>
      navigate(who?.trim() ? `/inventory/${encodeURIComponent(who.trim())}` : "/inventory"),
    ),
    handle("inventory.category", (slot) => {
      const path = location.pathname.startsWith("/inventory") ? location.pathname : "/inventory"
      navigate(withParams(location, path, { slot: slot?.trim() || null }))
    }),
    handle("group.open", open("/communities")),
    handle("group.search", (q) =>
      navigate(q?.trim() ? `/communities?q=${encodeURIComponent(q.trim())}` : "/communities"),
    ),
    handle("avatar.copy_to", (arg, asAccount) => {
      const text = arg?.trim() ?? ""
      const own = asAccount ?? shell.active
      const avatar = /^avatar:(\d+)$/.exec(text)
      // Pin "what you wear now" to the account it means, in case the active one changes.
      const source = text || (own === null ? "" : `avatar:${own}`)
      const from = avatar ? Number(avatar[1]) : own
      dialog.show(() => <CopyLookDialog source={source} from={from} onDone={() => dialog.close()} />, {
        title: avatar || !text ? "Copy look to another account" : "Copy outfit to another account",
        size: "sm",
      })
    }),
    handle("palette.open", () =>
      dialog.show(() => <CommandPalette />, { position: "top", label: "Command bar", size: "xl" }),
    ),
    handle("friends.compare", (arg) => {
      const other = arg?.trim() ? Number(arg) : null
      const b = other !== null && Number.isFinite(other) ? other : null
      dialog.show(() => <CompareFriendsDialog a={shell.active} b={b} onDone={() => dialog.close()} />, {
        title: "Compare friends",
        size: "md",
      })
    }),
    handle("help.shortcuts", () => dialog.show(() => <ShortcutsDialog />, { title: "Keyboard shortcuts", size: "lg" })),
    // Saved, so the window opens the same way next time.
    handle("view.sidebar", () => runBackend("settings.set", `sidebar_mode ${compact() ? "expanded" : "collapsed"}`)),
    handle("view.drawer", () => (roomy() ? runBackend("settings.set", "drawer") : setPeek((p) => !p))),
    handle("view.zoom_in", () => zoomBy(1)),
    handle("view.zoom_out", () => zoomBy(-1)),
    handle("view.zoom_reset", () => setZoom(1)),
    handle(
      "tab.new",
      onTab(() => tabActions.open("/")),
    ),
    handle(
      "tab.switch",
      onTab((key) => key && tabActions.activate(key)),
    ),
    handle("tab.close", onTab(tabActions.close)),
    handle("tab.close_others", onTab(tabActions.closeOthers)),
    handle("tab.close_right", onTab(tabActions.closeRight)),
    handle("tab.pin", onTab(tabActions.togglePin)),
    handle("tab.duplicate", onTab(tabActions.duplicate)),
    handle(
      "tab.next",
      onTab(() => tabActions.step(1)),
    ),
    handle(
      "tab.prev",
      onTab(() => tabActions.step(-1)),
    ),
    handle(
      "tab.move_right",
      onTab((key) => tabActions.shift(1, key)),
    ),
    handle(
      "tab.move_left",
      onTab((key) => tabActions.shift(-1, key)),
    ),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
      handle(
        `tab.go_${n}`,
        onTab(() => tabActions.goTo(n)),
      ),
    ),
    handle(
      "tab.go_last",
      onTab(() => tabActions.goTo(Number.POSITIVE_INFINITY)),
    ),
    handle(
      "tab.reopen",
      onTab(() => tabActions.reopen()),
    ),
    ...registerHubCommands(),
    ...registerWikiCommands({ visit: visitPath }),
    ...registerThemeCommands({ visit: visitPath, prompt }),
  ]
  onCleanup(() => {
    for (const f of off) f()
  })
  useThemeDrop()

  // Every navigation lands in a tab: screens replace the current tab, entities get their own.
  createEffect(on(here, (path) => tabActions.visit(path)))

  // Streamer mode: mask private content, forget reveals once it's off, and ask about
  // recording apps opening or closing. One question at a time; bonsai-core clears it
  // once streamer mode changes.
  createEffect(() => setRedacting(streamerHidden()))
  createEffect(
    on(
      () => shell.streamer.on,
      (on) => !on && resetStreamerUi(),
      { defer: true },
    ),
  )
  let streamerToast: number | undefined
  createEffect(
    on(
      () => shell.streamer.prompt?.seq,
      () => {
        if (streamerToast !== undefined) dismissToast(streamerToast)
        streamerToast = undefined
        const p = untrack(() => shell.streamer.prompt)
        if (!p || p.start === untrack(() => shell.streamer.on)) return
        const t = promptToast(p)
        streamerToast = showToast({
          title: t.title,
          persistent: true,
          actions: t.buttons.map((b) => ({
            label: b.label,
            onClick: () => {
              if (b.run) void run(b.run[0], b.run[1])
            },
          })),
        })
      },
    ),
  )

  // The start screen, or the tabs from last time. A reload on another page stays there.
  // Tabs are saved only after this, so the single launch tab never replaces the saved ones.
  const [started, setStarted] = createSignal(false)
  onMount(async () => {
    try {
      if (!isTauri() || here() !== "/") return
      const start = await commands.startTabs()
      tabActions.restore(start.tabs, start.active)
      syncTab()
    } finally {
      setStarted(true)
    }
  })
  // Remember the tabs for "Open on launch: Tabs from last time", a moment after they change.
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    if (!started() || shell.look.startScreen !== "last") return
    const saved = savedTabs(tabs)
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void commands.saveTabs(saved.tabs, saved.active), 1000)
  })
  onCleanup(() => clearTimeout(saveTimer))

  // Each tab remembers how far its page was scrolled. Only the active tab's screen exists, so
  // this is all a background tab keeps.
  let main: HTMLElement | undefined
  // The picture runs up into the active tab, so it is measured against the strip.
  let column: HTMLDivElement | undefined
  const [strip, setStrip] = createSignal<HTMLElement>()
  onMount(() => setStrip(column?.querySelector<HTMLElement>('[data-component="tab-strip"]') ?? undefined))
  onMount(() => {
    if (!column) return
    const observer = new ResizeObserver(([entry]) => setColumnWidth(entry.contentRect.width))
    observer.observe(column)
    onCleanup(() => observer.disconnect())
  })
  const scrolls = new Map<string, number>()
  const restoreScroll = (key: string, y: number) => {
    let tries = 0
    const tick = () => {
      if (!main || tabs.active !== key) return
      // Wait for the router to show the tab and the screen to grow tall enough.
      const ready = activeTab(tabs)?.path === here() && main.scrollHeight - main.clientHeight >= y
      if (ready || ++tries > 60) main.scrollTop = y
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  createEffect(
    on(
      () => [tabs.active, activeTab(tabs)?.path] as const,
      ([key], prev) => {
        if (prev && prev[0] === key) scrolls.delete(key) // a new page in the same tab starts at the top
        for (const k of scrolls.keys()) if (!tabs.tabs.some((t) => t.key === k)) scrolls.delete(k)
        restoreScroll(key, scrolls.get(key) ?? 0)
      },
      { defer: true },
    ),
  )
  // What you look at ranks higher in the command bar (`~/lib/history`). Opening the app on its
  // saved tabs isn't a visit.
  const shownPath = () => pathname(activeTab(tabs)?.path ?? "/")
  const viewer = () => String(shell.active ?? 0)
  createEffect(
    on(
      () => [viewer(), shownPath()] as const,
      ([account, path]) => {
        if (started()) noteVisit(account, path)
      },
      { defer: true },
    ),
  )
  createEffect(() => {
    const account = viewer()
    const path = shownPath()
    const title = tabs.titles[path]
    if (title && started()) untrack(() => noteDetails(account, path, { title }))
  })
  useAppearance()
  useWindowFrame(zoom)
  // Display settings, applied whenever they change.
  createEffect(() => {
    const root = document.documentElement.dataset
    root.density = shell.look.density
    root.motion = shell.look.motion
    setFormatLocale(shell.look.formatLocale)
    setClockFormat(shell.look.timeFormat)
    setRelativeDates(shell.look.relativeDates)
  })
  // CSS zoom on the root scales everything, including popovers, and keeps layout in px.
  createEffect(() => {
    document.documentElement.style.setProperty("zoom", String(zoom()))
  })

  // Backend toasts show once in the app toaster, then leave bonsai-core's list. A refetch that
  // raced the dismissal can bring one back, so remember what was shown.
  const shown = new Set<number>()
  createEffect(() => {
    for (const t of shell.toasts) {
      if (shown.has(t.id)) continue
      shown.add(t.id)
      showToast({
        title: t.text,
        variant: t.error ? "error" : t.retryAfterSecs ? "warning" : "neutral",
        countdownSecs: t.retryAfterSecs ?? undefined,
        key: t.host ?? undefined,
        action: t.action
          ? {
              label: t.action.label,
              onClick: () => void run(t.action?.command ?? "", t.action?.arg ?? null, t.account, true),
            }
          : undefined,
      })
      void commands.dismissToast(t.id)
    }
  })

  // Plugins add and drop commands as they load; the list is otherwise loaded once.
  createEffect(
    on(
      () => shell.pluginRev,
      () => void loadCommands(),
      { defer: true },
    ),
  )
  // A plugin command asked to open a screen: run its open command once per request.
  let opened = shell.pluginOpen?.seq ?? 0
  createEffect(() => {
    const o = shell.pluginOpen
    if (!o || o.seq <= opened) return
    opened = o.seq
    void run(o.command, o.arg)
  })

  makeEventListener(window, "keydown", shortcutListener(allowedWhileModerated))

  onMount(() => {
    Promise.all([loadCommands(), startSync()]).catch((e) => showToast(String(e)))
  })

  return (
    <div
      data-window-corner="all"
      data-status-bar={shell.look.statusBar ? "" : undefined}
      class="flex h-full min-h-0 flex-col bg-deep text-fg"
    >
      <TitleBar center={<TopSearch />}>
        <TopBar drawer={drawerShown()} />
      </TitleBar>
      <div class="flex min-h-0 flex-1">
        <AccountRail />
        <div class="flex min-w-0 flex-1 flex-col">
          <div class="flex min-h-0 flex-1">
            <Sidebar compact={compact()} />
            <div ref={column} class="relative isolate flex min-w-0 flex-1 flex-col">
              <Backdrop background={shownBackground()} strip={strip()} />
              <TabBar />
              {/* Its last panel (page, preview or drawer) takes the bottom-right corner. */}
              <div data-window-corner="bottom-right-last" class="relative flex min-h-0 flex-1">
                <main
                  ref={main}
                  data-scroller
                  class="min-h-0 flex-1 bg-canvas"
                  onScroll={(e) => scrolls.set(tabs.active, e.currentTarget.scrollTop)}
                >
                  <div class="flex h-full flex-col">
                    <ShellAlerts />
                    <ModerationDialog />
                    <ChallengeDialog />
                    <HubDialogs />
                    <ImportDialog />
                    <InstallDialog />
                    <ViewDialog />
                    <ActionsDialog />
                    <AutomationDialog />
                    <BudgetDialog />
                    <SecurityDialog />
                    <ErrorBoundary fallback={(err, reset) => <ScreenError error={err} reset={reset} />}>
                      {props.children}
                    </ErrorBoundary>
                  </div>
                </main>
                <Show when={preview()}>
                  {(p) => (
                    <aside
                      aria-label="Item preview"
                      data-scroller
                      class="flex w-72 shrink-0 flex-col gap-3 overflow-y-auto border-l border-line bg-canvas p-3"
                    >
                      <ItemPreview id={p().id} bundle={p().bundle} onClose={() => setPreview(null)} />
                    </aside>
                  )}
                </Show>
                <Show when={drawer() && roomy()}>
                  <Drawer />
                </Show>
                <Show when={!roomy() && peek()}>
                  <div class="absolute inset-y-0 right-0 z-20 flex shadow-xl">
                    <Drawer />
                  </div>
                </Show>
              </div>
            </div>
          </div>
        </div>
      </div>
      <Show when={shell.look.statusBar}>
        <StatusBar zoom={zoom()} />
      </Show>
    </div>
  )
}
