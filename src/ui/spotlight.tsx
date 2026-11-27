import {
  Calendar,
  CheckSquare,
  Clock,
  Eye,
  EyeOff,
  FolderPlus,
  Hash,
  House,
  Inbox,
  Monitor,
  Moon,
  Settings,
  StickyNote,
  Sun,
  Trash2,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useSnap } from "../data/store.tsx";
import { alive, byId } from "../domain/db.ts";
import {
  childFolders,
  folderConcealed,
  folderTrail,
  searchItems,
  searchTags,
} from "../domain/select.ts";
import { fold } from "../domain/text.ts";
import type { Db, Folder } from "../domain/types.ts";
import { openLinkedItem } from "./activity.tsx";
import { FolderGlyph } from "./folders.tsx";
import { useUi } from "./state.tsx";
import { setTheme, useTheme, type ThemeChoice } from "./theme.tsx";
import { cx, trapTab, useLayer } from "./ui.tsx";

type Row = {
  id: string;
  label: string;
  hint: string;
  icon: ReactNode;
  run: () => void;
};

function listedFolders(db: Db, needle: string, showHidden: boolean): Folder[] {
  const ordered: Folder[] = [];
  const walk = (parentId: string | null) => {
    for (const folder of childFolders(db, parentId)) {
      ordered.push(folder);
      walk(folder.id);
    }
  };
  walk(null);
  return ordered
    .filter((folder) => {
      if (needle) {
        const trail = folderTrail(db, folder.id)
          .map((part) => part.name)
          .join(" ");
        return fold(trail).includes(needle);
      }
      return showHidden || !folderConcealed(db, folder);
    })
    .slice(0, needle ? 8 : 12);
}

function spotGroup(id: string): string {
  if (id.startsWith("folder-")) return "folder";
  if (id.startsWith("person-")) return "person";
  if (id.startsWith("tag-")) return "tag";
  if (id.startsWith("item-")) return "item";
  if (id.startsWith("create-")) return "create";
  return "command";
}

const themes: { id: ThemeChoice; label: string; icon: LucideIcon }[] = [
  { id: "light", label: "Světlý vzhled", icon: Sun },
  { id: "dark", label: "Tmavý vzhled", icon: Moon },
  { id: "system", label: "Vzhled podle systému", icon: Monitor },
];

export function Spotlight() {
  const ui = useUi();
  if (!ui.spotlightOpen) return null;
  return <SpotlightPanel />;
}

function SpotlightPanel() {
  const { db } = useSnap();
  const ui = useUi();
  const theme = useTheme();
  const [location, setLocation] = useLocation();
  const panel = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [index, setIndex] = useState(0);
  const needle = fold(text.trim());
  const close = () => ui.setSpotlightOpen(false);
  const go = (href: string) => {
    ui.setMenuOpen(false);
    ui.setGlance(null);
    ui.setSelected(null);
    setLocation(href);
    close();
  };
  const folderId = location.match(/^\/folder\/([^/]+)/)?.[1] ?? null;
  const quoted = text.trim();
  const icon = (Icon: LucideIcon) => <Icon size={18} strokeWidth={1.75} />;
  const pages: Row[] = [
    {
      id: "home",
      label: "Domů",
      hint: "Stránka",
      icon: icon(House),
      run: () => go("/"),
    },
    {
      id: "today",
      label: "Dnes",
      hint: "Stránka",
      icon: icon(Sun),
      run: () => go("/today"),
    },
    {
      id: "calendar",
      label: "Kalendář",
      hint: "Stránka",
      icon: icon(Calendar),
      run: () => go("/calendar"),
    },
    {
      id: "inbox",
      label: "Nezařazené",
      hint: "Stránka",
      icon: icon(Inbox),
      run: () => go("/inbox"),
    },
    {
      id: "people",
      label: "Lidé",
      hint: "Stránka",
      icon: icon(Users),
      run: () => go("/people"),
    },
    {
      id: "activity",
      label: "Aktivita",
      hint: "Stránka",
      icon: icon(Clock),
      run: () => go("/aktivita"),
    },
    {
      id: "settings",
      label: "Nastavení",
      hint: "Stránka",
      icon: icon(Settings),
      run: () => go("/settings"),
    },
    {
      id: "trash",
      label: "Koš",
      hint: "Stránka",
      icon: icon(Trash2),
      run: () => go("/trash"),
    },
  ];
  const actions: Row[] = [
    {
      id: "new-task",
      label: "Nový úkol",
      hint: "Akce",
      icon: icon(CheckSquare),
      run: () => {
        close();
        ui.openQuick({ folderId, kind: "task" });
      },
    },
    {
      id: "new-note",
      label: "Nová poznámka",
      hint: "Akce",
      icon: icon(StickyNote),
      run: () => {
        close();
        ui.openQuick({ folderId, kind: "note" });
      },
    },
    {
      id: "new-folder",
      label: "Nová složka",
      hint: "Akce",
      icon: icon(FolderPlus),
      run: () => {
        close();
        ui.setFolderEdit({ id: null, parentId: null });
      },
    },
    {
      id: "hidden",
      label: ui.showHidden ? "Skrýt skryté složky" : "Ukázat skryté složky",
      hint: "Akce",
      icon: icon(ui.showHidden ? EyeOff : Eye),
      run: () => {
        ui.setShowHidden(!ui.showHidden);
        close();
      },
    },
    ...themes.map((entry) => ({
      id: `theme-${entry.id}`,
      label: entry.label,
      hint: entry.id === theme ? "Zapnuto" : "Vzhled",
      icon: icon(entry.icon),
      run: () => {
        setTheme(entry.id);
        close();
      },
    })),
  ];
  const commands = [...actions, ...pages].filter((row) =>
    needle
      ? fold(`${row.label} ${row.hint}`).includes(needle)
      : row.id !== "hidden" && !row.id.startsWith("theme-")
  );
  const folders: Row[] = listedFolders(db, needle, ui.showHidden).map(
    (folder) => ({
      id: `folder-${folder.id}`,
      label: folderTrail(db, folder.id)
        .map((part) => part.name)
        .join(" / "),
      hint: "Složka",
      icon: <FolderGlyph color={folder.color} className="h-[18px]" />,
      run: () =>
        go(folder.system === "inbox" ? "/inbox" : `/folder/${folder.id}`),
    })
  );
  const people: Row[] = needle
    ? alive(db.people)
        .filter((person) => fold(person.name).includes(needle))
        .slice(0, 4)
        .map((person) => ({
          id: `person-${person.id}`,
          label: person.name,
          hint: "Člověk",
          icon: icon(UserRound),
          run: () => go(`/people/${person.id}`),
        }))
    : [];
  const tags: Row[] = searchTags(db, text)
    .slice(0, 4)
    .map((tag) => ({
      id: `tag-${tag.id}`,
      label: tag.name,
      hint: "Štítek",
      icon: icon(Hash),
      run: () => go(`/tag/${tag.id}`),
    }));
  const items: Row[] = searchItems(db, text)
    .slice(0, 8)
    .map((item) => ({
      id: `item-${item.id}`,
      label: item.title,
      hint:
        byId(db.folders, item.folderId)?.name ??
        (item.type === "note" ? "Poznámka" : "Úkol"),
      icon: icon(item.type === "note" ? StickyNote : CheckSquare),
      run: () => {
        ui.setMenuOpen(false);
        openLinkedItem(db, item.id, ui, setLocation);
        close();
      },
    }));
  const creates: Row[] = quoted
    ? [
        {
          id: "create-task",
          label: `Nový úkol „${quoted}“`,
          hint: "Vytvořit",
          icon: icon(CheckSquare),
          run: () => {
            close();
            ui.openQuick({ folderId, kind: "task", text: quoted });
          },
        },
        {
          id: "create-note",
          label: `Nová poznámka „${quoted}“`,
          hint: "Vytvořit",
          icon: icon(StickyNote),
          run: () => {
            close();
            ui.openQuick({ folderId, kind: "note", text: quoted });
          },
        },
        {
          id: "create-folder",
          label: `Nová složka „${quoted}“`,
          hint: "Vytvořit",
          icon: icon(FolderPlus),
          run: () => {
            close();
            ui.setFolderEdit({ id: null, parentId: null, name: quoted });
          },
        },
      ]
    : [];
  const rows = [
    ...folders,
    ...commands,
    ...people,
    ...tags,
    ...items,
    ...creates,
  ];
  const active = rows.length === 0 ? 0 : Math.min(index, rows.length - 1);
  const run = (row: Row | undefined) => {
    row?.run();
  };
  useLayer((event) => {
    trapTab(event, panel.current);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const last = rows.length - 1;
      if (last < 0) return;
      setIndex((current) => {
        const from = Math.min(current, last);
        return event.key === "ArrowDown"
          ? Math.min(last, from + 1)
          : Math.max(0, from - 1);
      });
      return;
    }
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    const row = rows[active];
    if (!row) return;
    event.preventDefault();
    run(row);
  });
  useEffect(() => {
    document
      .getElementById(`spot-${active}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, text]);
  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 p-4 backdrop-blur-md"
      onMouseDown={close}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Spotlight"
        className="mx-auto mt-[14vh] w-[min(38rem,100%)] overflow-hidden rounded-[20px] border border-line bg-raised shadow-[0_28px_70px_-20px_rgba(0,0,0,0.55)] outline-none"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <input
          autoFocus
          className="w-full bg-transparent px-5 py-4 text-lg outline-none placeholder:text-muted"
          placeholder="Hledat, přejít, vytvořit"
          aria-label="Spotlight"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setIndex(0);
          }}
        />
        <div
          className="flex max-h-[min(28rem,58vh)] flex-col gap-1 overflow-y-auto border-t border-line p-2.5"
          role="listbox"
        >
          {rows.map((row, rowIndex) => {
            const grouped =
              rowIndex > 0 &&
              spotGroup(row.id) !== spotGroup(rows[rowIndex - 1]?.id ?? "");
            return (
              <button
                key={row.id}
                id={`spot-${rowIndex}`}
                type="button"
                role="option"
                aria-selected={rowIndex === active}
                className={cx(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm",
                  grouped && "mt-1.5",
                  rowIndex === active
                    ? "bg-accent-soft text-accent"
                    : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                )}
                onMouseEnter={() => setIndex(rowIndex)}
                onClick={() => run(row)}
              >
                <span
                  className={cx(
                    "grid size-8 shrink-0 place-items-center rounded-lg",
                    rowIndex === active
                      ? "bg-white/80 dark:bg-white/10"
                      : "bg-black/[0.04] dark:bg-white/[0.06]"
                  )}
                >
                  {row.icon}
                </span>
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                <span className="shrink-0 text-xs text-muted!">{row.hint}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
