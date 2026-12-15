/**
 * Made-up bookmarks with the shape of a real library: 7 spaces, 31 folders, 288
 * bookmarks, one space far denser than the rest, and a few very long or awkward titles
 * and addresses. Every address ends in .example, which can never be a real site.
 *
 * The output is the same on every run. Tests rely on these names:
 * - "Workshop" is the dense space: 9 folders, 96 bookmarks.
 * - "Paint" appears in a folder name, and in titles and addresses in other folders.
 * - "Shellac" appears only in Finishes; "Hinge" only in Projects.
 * - Paint Suppliers, Timber Merchants, Hand Tools and Finishes come first, because a test
 *   can only drop things on what is on screen. Paint Suppliers and Hand Tools each lose a
 *   bookmark in every browser, so they need several.
 * - "Telescope" appears only in the Astronomy space.
 */

// [space, [folder, color, number of bookmarks, topics]]
const LIBRARY = [
  [
    "Everyday",
    [
      ["News", "#f8bbd0", 5, ["Morning", "Local"]],
      ["Weather", "#A0F3A2", 9, ["Rain", "Wind", "Tide"]],
      ["Reference", "#FFBFC2", 6, ["Dictionary", "Atlas"]],
    ],
  ],
  ["Astronomy", [["Observing", "#FFC4A3", 18, ["Telescope", "Nebula", "Comet"]]]],
  [
    "Travel",
    [
      ["Trains", "#b2dfdb", 2, ["Sleeper"]],
      ["Walking", "#d1c4e9", 11, ["Coast", "Moor"]],
      ["Ferries", "#d1c4e9", 1, ["Island"]],
      ["Places to Stay", "#ffccbc", 5, ["Cabin", "Harbour"]],
    ],
  ],
  [
    "Workshop",
    [
      ["Paint Suppliers", "#FFB347", 7, ["Primer", "Enamel"]],
      ["Timber Merchants", "#FADC43", 4, ["Oak", "Larch"]],
      ["Hand Tools", "#F55666", 7, ["Chisel", "Plane"]],
      ["Finishes", "#95CFFF", 4, ["Shellac", "Wax"]],
      ["Safety", "#FF8695", 2, ["Dust"]],
      ["Power Tools", "#FFE066", 7, ["Router", "Lathe"]],
      ["Plans", "#bbdefb", 27, ["Cabinet", "Stool", "Paint Rack", "Bench"]],
      ["Videos", "#CCE7CD", 4, ["Joinery"]],
      ["Projects", "#F55666", 34, ["Hinge", "Bookcase", "Drawer", "Clock"]],
    ],
  ],
  [
    "Home",
    [
      ["Repairs", "#FFC4A3", 2, ["Boiler"]],
      ["Recipes", "#d7ccc8", 10, ["Soup", "Bread"]],
      ["Garden", "#FFBFC2", 13, ["Rose", "Compost", "Pond"]],
    ],
  ],
  [
    "Personal",
    [
      ["Reading", "#D3A8FF", 4, ["Novel"]],
      ["Music", "#95CFFF", 4, ["Cello"]],
      ["Running", "#D3A8FF", 8, ["Trail", "Track"]],
      ["Gifts", "#b2dfdb", 1, ["Pottery"]],
      ["Languages", "#f0f4c3", 1, ["Welsh"]],
    ],
  ],
  [
    "Other",
    [
      ["Unsorted", "#F7A8E3", 13, ["Map", "Kite", "Button"]],
      ["Forms", "#F1DFAA", 1, ["Library Card"]],
      ["Codes", "#FADC43", 2, ["Postal"]],
      ["Shops", "#CCE7CD", 15, ["Lamp", "Teapot", "Umbrella"]],
      ["Typography", "#dcedc8", 13, ["Serif", "Grid"]],
      ["Archive", "#f0f4c3", 48, ["Radio", "Postcard", "Ticket", "Coin"]],
    ],
  ],
];

const KINDS = [
  "Guide",
  "Basics",
  "Directory",
  "Calculator",
  "Checklist",
  "Forum",
  "Newsletter",
  "Catalogue",
  "Calendar",
  "Glossary",
  "Workbook",
  "Gallery",
  "Index",
];

// Mixed in at regular intervals, because real titles and addresses look like this too.
const LONG = " and everything around it, explained slowly with diagrams, tables and footnotes";
const TITLE_ENDINGS = [
  "",
  "",
  " | Home",
  " – Überblick & Café “Notes”",
  "",
  LONG,
  ' <b>"Draft"</b>',
];
const ADDRESS_ENDINGS = ["", "", "/", "?page=2&sort=new", "", "#section-3", "/a/b?x=1#/view/7"];

const CREATED = "2026-01-05T09:00:00.000Z";

/** A valid UUID made from a counter, so ids are the same on every run. */
const uuid = (kind, n) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function makeSampleData() {
  const data = {
    version: 1,
    updatedAt: CREATED,
    spaces: [],
    groups: [],
    bookmarks: [],
    tombstones: [],
  };
  const stamps = { createdAt: CREATED, updatedAt: CREATED };

  LIBRARY.forEach(([name, folders], order) => {
    const spaceId = uuid("a", data.spaces.length);
    data.spaces.push({ id: spaceId, name, order, ...stamps });

    folders.forEach(([name, color, count, topics], order) => {
      const groupId = uuid("b", data.groups.length);
      data.groups.push({ id: groupId, name, spaceId, color, order, ...stamps });

      for (let order = 0; order < count; order++) {
        const n = data.bookmarks.length;
        const topic = topics[order % topics.length];
        const kind = KINDS[n % KINDS.length];
        const site = topic.toLowerCase().replaceAll(" ", "-");
        data.bookmarks.push({
          id: uuid("c", n),
          url: `https://www.${site}.example/${kind.toLowerCase()}/${n}${ADDRESS_ENDINGS[n % 7]}`,
          title: `${topic} ${kind}${TITLE_ENDINGS[n % 7]}`,
          groupId,
          order,
          ...stamps,
        });
      }
    });
  });

  // The two longest things in the real library.
  data.bookmarks.at(-1).title = `Coin${LONG.repeat(4)}`.slice(0, 255);
  data.bookmarks.at(-2).url += `?state=${"k3yb0ard".repeat(66)}`;
  return data;
}

export const sample = makeSampleData();
export const sampleText = JSON.stringify(sample, null, 2);

export const spaceNamed = (name) => sample.spaces.find((space) => space.name === name);
