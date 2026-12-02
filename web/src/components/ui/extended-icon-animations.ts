import type { Animation } from "react-useanimations";

type Point = [number, number];

function lineIcon(name: string, ...paths: Point[][]): Animation {
    return {
        animationData: {
            nm: name,
            w: 24,
            h: 24,
            fr: 30,
            ip: 0,
            op: 15,
            layers: [
                {
                    ind: 1,
                    ty: 4,
                    ip: 0,
                    op: 15,
                    ks: {
                        o: { k: 100 },
                        a: { k: [12, 12] },
                        p: { k: [12, 12] },
                        s: {
                            a: 1,
                            k: [
                                { t: 0, s: [100, 100] },
                                { t: 6, s: [90, 90] },
                                { t: 14, s: [100, 100] },
                            ],
                        },
                    },
                    shapes: [
                        ...paths.map((points) => ({
                            ty: "sh",
                            ks: { k: { v: points, i: points.map(() => [0, 0]), o: points.map(() => [0, 0]), c: false } },
                        })),
                        { ty: "st", c: { k: [0, 0, 0, 1] }, o: { k: 100 }, w: { k: 2 }, lc: 2, lj: 2 },
                    ],
                },
            ],
        },
    };
}

// The upstream looping arrows are blank at rest in one-shot controls.
export const arrowDown = /* @__PURE__ */ lineIcon(
    "arrowDown",
    [
        [12, 4],
        [12, 20],
    ],
    [
        [5, 13],
        [12, 20],
        [19, 13],
    ],
);
export const arrowUp = /* @__PURE__ */ lineIcon(
    "arrowUp",
    [
        [12, 20],
        [12, 4],
    ],
    [
        [5, 11],
        [12, 4],
        [19, 11],
    ],
);

export const cat = /* @__PURE__ */ lineIcon(
    "cat",
    [
        [4, 13],
        [4, 4],
        [9, 8],
        [15, 8],
        [20, 4],
        [20, 13],
        [18, 18],
        [15, 20],
        [9, 20],
        [6, 18],
        [4, 13],
    ],
    [
        [9, 13],
        [9, 14],
    ],
    [
        [15, 13],
        [15, 14],
    ],
    [
        [11, 16],
        [12, 17],
        [13, 16],
    ],
);
export const rabbit = /* @__PURE__ */ lineIcon(
    "rabbit",
    [
        [7, 11],
        [6, 5],
        [7, 2],
        [9, 3],
        [11, 9],
        [13, 9],
        [15, 3],
        [17, 2],
        [18, 5],
        [17, 11],
        [19, 14],
        [18, 18],
        [15, 21],
        [9, 21],
        [6, 18],
        [5, 14],
        [7, 11],
    ],
    [
        [9, 14],
        [9, 15],
    ],
    [
        [15, 14],
        [15, 15],
    ],
    [
        [11, 17],
        [12, 18],
        [13, 17],
    ],
);
export const bot = /* @__PURE__ */ lineIcon(
    "bot",
    [
        [4, 8],
        [20, 8],
        [20, 19],
        [4, 19],
        [4, 8],
    ],
    [
        [12, 8],
        [12, 4],
    ],
    [
        [2, 12],
        [2, 15],
    ],
    [
        [22, 12],
        [22, 15],
    ],
    [
        [9, 13],
        [9, 14],
    ],
    [
        [15, 13],
        [15, 14],
    ],
);
export const rocket = /* @__PURE__ */ lineIcon(
    "rocket",
    [
        [8, 14],
        [10, 9],
        [14, 5],
        [21, 3],
        [19, 10],
        [15, 14],
        [10, 16],
        [8, 14],
    ],
    [
        [8, 14],
        [4, 15],
        [6, 10],
        [10, 9],
    ],
    [
        [10, 16],
        [9, 20],
        [14, 18],
        [15, 14],
    ],
    [
        [5, 17],
        [3, 21],
        [7, 19],
    ],
    [
        [16, 8],
        [16, 9],
    ],
);
export const hand = /* @__PURE__ */ lineIcon("hand", [
    [8, 12],
    [8, 6],
    [9, 5],
    [10, 6],
    [10, 10],
    [10, 3],
    [12, 2],
    [13, 3],
    [13, 10],
    [13, 4],
    [15, 3],
    [16, 4],
    [16, 11],
    [16, 7],
    [18, 6],
    [19, 7],
    [19, 15],
    [17, 20],
    [15, 22],
    [10, 22],
    [7, 19],
    [4, 14],
    [5, 12],
    [7, 13],
    [8, 14],
]);
export const coins = /* @__PURE__ */ lineIcon(
    "coins",
    [
        [3, 8],
        [5, 5],
        [12, 5],
        [15, 7],
        [15, 11],
        [12, 13],
        [5, 13],
        [3, 11],
        [3, 8],
        [5, 10],
        [12, 10],
        [15, 8],
    ],
    [
        [3, 11],
        [3, 15],
        [5, 17],
        [9, 17],
    ],
    [
        [12, 16],
        [15, 14],
        [19, 14],
        [21, 16],
        [21, 19],
        [19, 21],
        [15, 21],
        [12, 19],
        [12, 16],
        [15, 18],
        [19, 18],
        [21, 16],
    ],
);

const sidePanel: Point[] = [
    [3, 5],
    [21, 5],
    [21, 19],
    [3, 19],
    [3, 5],
];
const leftGuide: Point[] = [
    [8, 5],
    [8, 19],
];
const rightGuide: Point[] = [
    [16, 5],
    [16, 19],
];
const leftArrow: Point[] = [
    [14, 9],
    [11, 12],
    [14, 15],
];
const rightArrow: Point[] = [
    [10, 9],
    [13, 12],
    [10, 15],
];

export const panelLeftOpen = /* @__PURE__ */ lineIcon("panel-left-open", sidePanel, leftGuide, rightArrow);
export const panelLeftClose = /* @__PURE__ */ lineIcon("panel-left-close", sidePanel, leftGuide, leftArrow);
export const panelRightOpen = /* @__PURE__ */ lineIcon("panel-right-open", sidePanel, rightGuide, leftArrow);
export const panelRightClose = /* @__PURE__ */ lineIcon("panel-right-close", sidePanel, rightGuide, rightArrow);
