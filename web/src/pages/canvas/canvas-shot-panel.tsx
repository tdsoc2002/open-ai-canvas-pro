import { useEffect, useMemo, useState, type ReactNode } from "react";
import { App, Button, Input, InputNumber, Pagination, Select, Spin } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppModal } from "@/components/ui/product/app-modal";
import { ArrowDown, BarChart3, Check, Clapperboard, Coins, Copy, Eye, EyeOff, Focus, Image, Info, LayoutGrid, Pencil, Plus, ReceiptText, Search, Video, X } from "@/components/ui/icons";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { CanvasVideoPreviewImage } from "@/components/canvas/canvas-video-preview-image";
import { formatCredits } from "@/lib/credit-format";
import { buildGenerationNodeTitle } from "@/lib/canvas/canvas-generation-title";
import { nodeGenerationPrompt } from "@/lib/canvas/generation-contract";
import { isCanvasImageSourceNode } from "@/lib/canvas/canvas-image-source";
import { drawReport, nextShotCode, shotDirectory, type ShotGroup, type ShotItem } from "@/lib/canvas/shot-directory";
import { changeCanvasShots, getCanvasDraws, getCanvasShots, type CanvasShot, type DrawRecord, type ShotAction, type ShotChange, type ShotReport } from "@/services/api/canvas-shots";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import "./canvas-shot-panel.css";

type Props = {
    canvasId: string;
    scope: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    selected: Set<string>;
    onClose: () => void;
} & (
    | { preview: { report: ShotReport; records: Record<string, DrawRecord[]>; tools: ReactNode } }
    | {
          preview?: never;
          save: () => Promise<boolean>;
          onFocus: (id: string) => void;
          onCopy: (id: string) => void;
          onCreate: (kind: "image" | "video", title: string) => CanvasNodeData;
      }
);

const actionLabels: Record<ShotAction, string> = {
    create: "创建镜头",
    insert: "插入补镜",
    assign: "加入已有镜头",
    detach: "移出镜头",
    rename: "修改镜头名称",
    table: "按分镜行编号",
};
const statusLabel: Record<string, string> = { settled: "已结算", refunded: "全退", reserved: "已冻结", running: "生成中", uncertain: "待确认" };
const itemCode = (item: ShotItem) => (item.saved ? "A" + String(item.saved.number).padStart(3, "0") : "");
const groupCode = (g: ShotGroup) => g.shot?.code ?? itemCode(g.items[0]);

function caption(item: ShotItem) {
    const kind = item.ref.kind === "image" ? "图片" : "视频";
    const title = item.node?.title || item.ref.title || kind;
    if (title !== kind || !item.node || item.node.metadata?.manualTitle) return title;
    return buildGenerationNodeTitle(nodeGenerationPrompt(item.node), title);
}

const groupName = (g: ShotGroup) => (g.shot ? g.name || "未命名镜头" : caption(g.items[0]));

function noDrawReason(item: ShotItem | undefined, mineOnly: boolean) {
    if (mineOnly) return "暂无我的生成订单";
    const metadata = item?.node?.metadata;
    if (metadata?.independentCreation) return "独立副本不继承原素材的抽数";
    if (metadata?.taskId || metadata?.mediaVersions?.some((version) => version.source === "generate")) return "有生成任务，暂无关联订单";
    if (isCanvasImageSourceNode(item?.node) || metadata?.mediaVersions?.some((version) => version.source === "upload")) return "上传或引用素材不计抽数";
    return "暂无关联的生成订单";
}

export function CanvasShotPanel(props: Props) {
    const { canvasId, scope, onClose, preview } = props;
    const query = useQuery({ queryKey: ["canvas-shots", scope, canvasId], queryFn: ({ signal }) => getCanvasShots(canvasId, signal), enabled: !preview, retry: false, refetchInterval: 15000, gcTime: 0 });
    const client = useQueryClient();
    useEffect(() => {
        if (preview) return;
        const reload = () => void client.invalidateQueries({ queryKey: ["canvas-shots", scope, canvasId] });
        window.addEventListener("wallet:updated", reload);
        return () => window.removeEventListener("wallet:updated", reload);
    }, [scope, canvasId, client, preview]);

    return (
        <AppModal flush open closable={false} footer={null} width="min(1140px, calc(100vw - 32px))" className="shot-book-modal" onCancel={onClose} keyboard title={null}>
            <section className="shot-book" data-canvas-no-zoom data-canvas-wheel-scroll aria-label="镜头抽卡">
                {preview ? (
                    <ShotWorkspace {...props} report={preview.report} />
                ) : query.isPending ? (
                    <>
                        <header className="shot-book-head">
                            <div className="shot-book-brand">
                                <Clapperboard className="size-4 text-muted-foreground" />
                                <h2 className="shot-book-title">镜头抽卡</h2>
                            </div>
                            <button type="button" className="shot-book-close ml-auto" aria-label="关闭" onClick={onClose}>
                                <X className="size-4" />
                            </button>
                        </header>
                        <div className="shot-state-pane">
                            <Spin />
                        </div>
                    </>
                ) : query.isError ? (
                    <>
                        <header className="shot-book-head">
                            <div className="shot-book-brand">
                                <Clapperboard className="size-4 text-muted-foreground" />
                                <h2 className="shot-book-title">镜头抽卡</h2>
                            </div>
                            <button type="button" className="shot-book-close ml-auto" aria-label="关闭" onClick={onClose}>
                                <X className="size-4" />
                            </button>
                        </header>
                        <div className="shot-state-pane" role="alert">
                            <p className="shot-error-text">{query.error.message}</p>
                            <div className="shot-state-actions">
                                <Button onClick={() => void query.refetch()}>重新读取</Button>
                                <Button
                                    type="primary"
                                    onClick={async () => {
                                        if ("save" in props && (await props.save())) void query.refetch();
                                    }}
                                >
                                    保存画布后重试
                                </Button>
                            </div>
                        </div>
                    </>
                ) : (
                    <ShotWorkspace {...props} report={query.data} />
                )}
            </section>
        </AppModal>
    );
}

function ShotWorkspace(props: Props & { report: ShotReport }) {
    const { nodes, connections, selected, canvasId, report, scope, onClose } = props;
    const { message } = App.useApp();
    const client = useQueryClient();
    const { groups, selectedItems } = useMemo(() => shotDirectory(report, canvasId, nodes, connections, selected), [report, canvasId, nodes, connections, selected]);
    const table = nodes.find((n) => selected.has(n.id) && (n.metadata?.storyboard?.rows.length || n.metadata?.batchTable?.rows.length));
    const [stats, setStats] = useState(Boolean(props.preview));
    const [byItem, setByItem] = useState(false);
    const [showEmpty, setShowEmpty] = useState(false);
    const [current, setCurrent] = useState("");
    const [target, setTarget] = useState("");
    const [filter, setFilter] = useState("");
    const [editor, setEditor] = useState<{ action: ShotAction; items: ShotItem[]; shot?: CanvasShot }>();
    const [episode, setEpisode] = useState(1);
    const [title, setTitle] = useState("");
    const [destination, setDestination] = useState<string>();
    const group = groups.find((g) => g.key === current) ?? groups.find((g) => g.items.some((i) => i.selected)) ?? groups.find((g) => g.images + g.videos > 0) ?? groups[0];
    const item = group?.items.find((i) => i.key === target) ?? group?.items.find((i) => i.selected) ?? group?.items.find((i) => i.totals?.draws) ?? group?.items[0];
    const openGroup = (key: string, itemKey = "") => {
        setCurrent(key);
        setTarget(itemKey);
        if (stats) setFilter("");
        setStats(false);
    };
    const keyword = filter.trim().toLowerCase();
    const filtered = keyword ? groups.filter((g) => [groupCode(g), groupName(g), g.name, g.shot ? "" : "独立素材"].join(" ").toLowerCase().includes(keyword)) : groups;
    const edit = (action: ShotAction, items: ShotItem[] = [], shot?: CanvasShot) => {
        setEditor({ action, items, shot });
        setTitle(action === "rename" ? shot?.title || "" : "");
        setDestination(undefined);
        const row = table?.metadata?.storyboard?.rows[0] ?? table?.metadata?.batchTable?.rows[0];
        const existing = action === "table" && row ? report.shots.find((s) => s.canvasId === canvasId && s.rowKey === "row:" + JSON.stringify([table?.id, row.id])) : undefined;
        setEpisode(existing?.episode ?? shot?.episode ?? group?.shot?.episode ?? episode);
    };
    const mutation = useMutation({
        mutationFn: async (change: ShotChange) => {
            if (!("save" in props)) throw new Error("预览数据只读");
            if ((change.action === "table" || change.targets?.length) && !(await props.save())) throw new Error("画布尚未同步，未修改镜头归属。请保存后重试。");
            return changeCanvasShots(canvasId, change);
        },
        onSuccess: async (shot, change) => {
            setEditor(undefined);
            setFilter("");
            await client.invalidateQueries({ queryKey: ["canvas-shots", scope, canvasId] });
            openGroup(shot.id || editor?.items[0]?.key || "");
            const first = change.targets?.[0];
            if (first) setTarget(JSON.stringify([canvasId, first.kind, first.rootId]));
            message.success(shot.code ? shot.code + " · " + actionLabels[change.action] + "成功" : actionLabels[change.action] + "成功");
        },
        onError: (e) => message.error(e.message),
    });
    const addTarget = (kind: "image" | "video", nextTitle: string) => {
        if (!("onCreate" in props) || !group?.shot) return;
        const node = props.onCreate(kind, nextTitle);
        mutation.mutate({ action: "assign", shotId: group.shot.id, targets: [{ rootId: node.id, kind, title: nextTitle }] });
    };
    const a = editor?.action;
    const confirm = () => {
        if (!editor) return;
        mutation.mutate({ action: editor.action, episode, title: title.trim(), shotId: editor.shot?.id ?? destination, tableId: a === "table" ? table?.id : undefined, targets: editor.items.map((i) => i.ref) });
    };

    return (
        <>
            <header className="shot-book-head">
                <div className="shot-book-brand">
                    <Clapperboard className="size-4 text-muted-foreground" />
                    <h2 className="shot-book-title">镜头抽卡</h2>
                </div>
                <div className="shot-tabs" role="group" aria-label="视图切换">
                    {["镜头目录", "抽卡统计"].map((v, i) => (
                        <button key={v} type="button" aria-pressed={stats === Boolean(i)} onClick={() => setStats(Boolean(i))}>
                            {i === 0 ? <LayoutGrid className="size-4" /> : <BarChart3 className="size-4" />}
                            {v}
                        </button>
                    ))}
                </div>
                <div className="shot-book-tools">
                    {props.preview ? (
                        props.preview.tools
                    ) : (
                        <>
                            {selectedItems.length > 0 && (
                                <div className="shot-selection-bar">
                                    <span className="shot-selection-label">已选 {selectedItems.length}</span>
                                    <Button size="small" onClick={() => edit("create", selectedItems)}>
                                        选区建镜
                                    </Button>
                                    <Button size="small" disabled={!report.shots.length} onClick={() => edit("assign", selectedItems)}>
                                        加入镜头
                                    </Button>
                                    {selectedItems.some((i) => i.shotId) && (
                                        <Button
                                            size="small"
                                            onClick={() =>
                                                edit(
                                                    "detach",
                                                    selectedItems.filter((i) => i.shotId),
                                                )
                                            }
                                        >
                                            移出
                                        </Button>
                                    )}
                                </div>
                            )}
                            {table && (
                                <Button size="small" onClick={() => edit("table")}>
                                    分镜表编号
                                </Button>
                            )}
                            <Button type="primary" size="small" icon={<Plus className="size-3.5" />} onClick={() => edit("create")}>
                                新建镜头
                            </Button>
                        </>
                    )}
                    <button type="button" className="shot-book-close" aria-label="关闭" onClick={onClose}>
                        <X className="size-4" />
                    </button>
                </div>
            </header>

            {stats ? (
                <DrawReport groups={groups} mineOnly={report.mineOnly} byItem={byItem} setByItem={setByItem} showEmpty={showEmpty} setShowEmpty={setShowEmpty} openGroup={openGroup} />
            ) : (
                <div className="shot-grid">
                    <nav className="shot-nav" aria-label="镜头目录">
                        <div className="shot-nav-search">
                            <Input size="small" prefix={<Search className="size-3.5 text-muted-foreground" />} placeholder="搜索编号或名称" allowClear value={filter} onChange={(e) => setFilter(e.target.value)} />
                        </div>
                        <div className="shot-nav-list">
                            {filtered.map((g, i) => {
                                const code = groupCode(g);
                                const draws = g.images + g.videos;
                                const preview = g.items.find((t) => t.node);
                                const name = groupName(g);
                                return (
                                    <div key={g.key} className="shot-nav-group">
                                        {(!i || g.shot?.episode !== filtered[i - 1].shot?.episode) && <h4>{g.shot ? "第 " + g.shot.episode + " 集" : "独立素材"}</h4>}
                                        <button type="button" aria-pressed={g.key === group?.key} className="shot-entry" onClick={() => openGroup(g.key)}>
                                            <span className="shot-art shot-thumb">{preview ? <ShotArt item={preview} compact /> : <Clapperboard className="size-4" />}</span>
                                            <span className="shot-entry-text">
                                                <span className="shot-entry-name" title={name}>
                                                    {name}
                                                </span>
                                                <span className="shot-entry-meta">
                                                    {code && <span className="shot-entry-code">{code}</span>}
                                                    {g.shot ? (
                                                        `${g.items.length} 项素材`
                                                    ) : (
                                                        <>
                                                            <i className="shot-media-dot" data-kind={g.items[0].ref.kind} />
                                                            {g.items[0].ref.kind === "image" ? "图片" : "视频"}
                                                        </>
                                                    )}
                                                </span>
                                            </span>
                                            <span className="shot-entry-draws" data-empty={!draws}>
                                                {draws ? draws + " 抽" : <span aria-label="无记录">—</span>}
                                            </span>
                                        </button>
                                    </div>
                                );
                            })}
                            {!filtered.length && <p className="shot-empty-inline">{filter ? "未找到匹配项" : "暂无镜头或素材"}</p>}
                        </div>
                    </nav>

                    <main className="shot-stage">
                        {group ? (
                            group.shot ? (
                                <>
                                    <div className="shot-stage-head">
                                        <div className="shot-stage-title-row">
                                            <span className="shot-code-badge">{group.shot.code}</span>
                                            <button type="button" className="shot-stage-rename" disabled={!!props.preview} aria-label="修改镜头名称" onClick={() => edit("rename", [], group.shot)}>
                                                <span className="shot-stage-name">{group.name || "未命名镜头"}</span>
                                                {!props.preview && <Pencil className="size-3.5 shrink-0" />}
                                            </button>
                                        </div>
                                        {!props.preview && (
                                            <div className="shot-stage-tools">
                                                {["首帧", "尾帧", "视频"].map((label) => (
                                                    <Button key={label} size="small" icon={<Plus className="size-3.5" />} disabled={mutation.isPending} onClick={() => addTarget(label === "视频" ? "video" : "image", group.shot!.code + " · " + label)}>
                                                        {label}
                                                    </Button>
                                                ))}
                                                <Button size="small" onClick={() => edit("insert", [], group.shot)}>
                                                    补镜
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                    <div className="shot-group-summary">
                                        <strong>
                                            {report.mineOnly ? "我的抽数" : "整镜合计"} {group.images + group.videos} 抽
                                        </strong>
                                        <span>
                                            <i className="shot-media-dot" data-kind="image" />
                                            图片 {group.images}
                                        </span>
                                        <span>
                                            <i className="shot-media-dot" data-kind="video" />
                                            视频 {group.videos}
                                        </span>
                                        <span>
                                            <Coins className="size-3.5" />
                                            {formatCredits(group.charged)} 积分
                                        </span>
                                    </div>
                                    <div className="shot-stage-body">
                                        {group.items.length > 0 ? (
                                            <div className="shot-gallery">
                                                {group.items.map((t) => {
                                                    const draws = t.totals?.draws ?? 0;
                                                    return (
                                                        <button key={t.key} type="button" className="shot-card" aria-pressed={t.key === item?.key} onClick={() => setTarget(t.key)}>
                                                            <span className="shot-art">
                                                                <ShotArt item={t} />
                                                                {t.key === item?.key && group.items.length > 1 && (
                                                                    <span className="shot-card-check">
                                                                        <Check className="size-3.5" />
                                                                    </span>
                                                                )}
                                                            </span>
                                                            <span className="shot-card-bar">
                                                                {t.ref.kind === "video" ? <Video className="size-3.5 shrink-0" /> : <Image className="size-3.5 shrink-0" />}
                                                                <span className="shot-card-name">{caption(t)}</span>
                                                                {draws > 0 && <span className="shot-card-draws">{draws} 抽</span>}
                                                            </span>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <div className="shot-empty-stage">暂无关联目标</div>
                                        )}
                                    </div>
                                </>
                            ) : item ? (
                                <div className="shot-single-stage">
                                    <div className="shot-single-frame">
                                        <ShotArt item={item} />
                                    </div>
                                </div>
                            ) : null
                        ) : (
                            <div className="shot-empty-stage">暂无镜头与素材</div>
                        )}
                    </main>

                    <aside className="shot-aside">
                        {item ? (
                            <>
                                <div className="shot-aside-body">
                                    <ShotDetail previewRecords={props.preview?.records} key={item.key} item={item} code={itemCode(item)} scope={scope} canvasId={canvasId} mineOnly={report.mineOnly} />
                                </div>
                                {"onFocus" in props && item.node && (
                                    <div className="shot-aside-actions">
                                        <Button block icon={<Focus className="size-3.5" />} onClick={() => props.onFocus(item.node!.id)}>
                                            定位并编辑提示词
                                        </Button>
                                        <div className={report.shots.length ? "shot-aside-grid" : undefined}>
                                            <Button block={!report.shots.length} icon={<Plus className="size-3.5" />} onClick={() => edit("create", [item])}>
                                                用此建镜
                                            </Button>
                                            {report.shots.length > 0 && <Button onClick={() => edit("assign", [item])}>{item.shotId ? "更换镜头" : "加入镜头"}</Button>}
                                        </div>
                                        <div className={item.shotId ? "shot-aside-grid" : undefined}>
                                            <Button type="text" block={!item.shotId} icon={<Copy className="size-3.5" />} onClick={() => props.onCopy(item.node!.id)}>
                                                复制独立素材
                                            </Button>
                                            {item.shotId && <Button onClick={() => edit("detach", [item])}>移出镜头</Button>}
                                        </div>
                                    </div>
                                )}
                            </>
                        ) : (
                            <div className="shot-empty-stage">未选择目标</div>
                        )}
                    </aside>
                </div>
            )}

            {editor && (
                <AppModal
                    open
                    title={actionLabels[editor.action]}
                    width={400}
                    onCancel={() => !mutation.isPending && setEditor(undefined)}
                    onOk={confirm}
                    confirmLoading={mutation.isPending}
                    okText="确认"
                    cancelText="取消"
                    okButtonProps={{ disabled: (a === "assign" && !destination) || (a === "rename" && !title.trim()) || ((a === "table" || a === "create") && !episode) }}
                >
                    <div className="shot-form">
                        {(a === "create" || a === "table") && (
                            <label className="shot-field">
                                <span>所属集数</span>
                                <InputNumber<number> className="!w-full" min={1} max={9999} precision={0} value={episode || null} onChange={(v) => setEpisode(v ?? 0)} />
                            </label>
                        )}
                        {(a === "insert" || a === "create") && episode > 0 ? (
                            <div className="shot-next">
                                <span>预计镜号</span>
                                <b>{nextShotCode(report.shots, episode, editor.shot)}</b>
                            </div>
                        ) : null}
                        {(a === "create" || a === "rename" || a === "insert") && (
                            <label className="shot-field">
                                <span>镜头名称</span>
                                <Input placeholder="镜头名称" aria-label="镜头名称" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
                            </label>
                        )}
                        {a === "assign" && (
                            <label className="shot-field">
                                <span>目标镜头</span>
                                <Select<string>
                                    className="w-full"
                                    showSearch
                                    optionFilterProp="label"
                                    placeholder="选择镜头"
                                    value={destination}
                                    onChange={(value) => setDestination(value)}
                                    options={report.shots.map((s) => ({ value: s.id, label: s.code + " " + s.title }))}
                                />
                            </label>
                        )}
                    </div>
                </AppModal>
            )}
        </>
    );
}

function DrawReport({
    groups,
    mineOnly,
    byItem,
    setByItem,
    showEmpty,
    setShowEmpty,
    openGroup,
}: {
    groups: ShotGroup[];
    mineOnly: boolean;
    byItem: boolean;
    setByItem: (value: boolean) => void;
    showEmpty: boolean;
    setShowEmpty: (value: boolean) => void;
    openGroup: (key: string, itemKey?: string) => void;
}) {
    const report = useMemo(() => drawReport(groups, byItem), [groups, byItem]);
    const shots = groups.length - report.independent;
    const active = report.rows.filter((row) => row.draws > 0);
    const empty = report.rows.length - active.length;
    const rows = showEmpty ? report.rows : active;
    return (
        <div className="shot-report">
            <div className="shot-metrics">
                <div className="shot-report-figure">
                    <span aria-hidden="true" className="shot-total-ring" style={report.draws ? { background: `conic-gradient(var(--cn-type-image) ${(report.images / report.draws) * 100}%, var(--cn-type-video) 0)` } : undefined}>
                        <BarChart3 className="size-5" />
                    </span>
                    <div className="shot-metric-cell">
                        <span>{mineOnly ? "我的总抽数" : "总抽数"}</span>
                        <strong>{report.draws}</strong>
                    </div>
                </div>
                <div className="shot-metric-cell">
                    <span>
                        <i className="shot-media-dot" data-kind="image" />
                        图片抽数
                    </span>
                    <strong>{report.images}</strong>
                </div>
                <div className="shot-metric-cell">
                    <span>
                        <i className="shot-media-dot" data-kind="video" />
                        视频抽数
                    </span>
                    <strong>{report.videos}</strong>
                </div>
                <div className="shot-metric-cell">
                    <span>
                        <Coins className="size-3.5" />
                        实扣积分
                    </span>
                    <strong>{formatCredits(report.charged)}</strong>
                </div>
            </div>
            <div className="shot-report-tools">
                {shots > 0 && (
                    <div className="shot-tabs" role="group" aria-label="统计方式">
                        <button type="button" aria-pressed={!byItem} onClick={() => setByItem(false)}>
                            按镜头汇总
                        </button>
                        <button type="button" aria-pressed={byItem} onClick={() => setByItem(true)}>
                            按素材查看
                        </button>
                    </div>
                )}
                <span>
                    {shots > 0 && `${shots} 镜`}
                    {shots > 0 && report.independent > 0 && " · "}
                    {report.independent > 0 && `${report.independent} 项独立素材`}
                </span>
                {empty > 0 && (
                    <button className="shot-toggle-empty" type="button" aria-pressed={showEmpty} onClick={() => setShowEmpty(!showEmpty)}>
                        {showEmpty ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                        {showEmpty ? "隐藏" : "显示"}无记录项（{empty}）
                    </button>
                )}
            </div>
            <div className="shot-report-scroll" data-canvas-wheel-scroll>
                {rows.length ? (
                    <table aria-label="抽卡次数明细">
                        <thead>
                            <tr>
                                <th>{shots && !byItem ? "镜头 / 独立素材" : "素材"}</th>
                                <th aria-sort="descending">
                                    抽数 <ArrowDown className="inline-block size-3.5" />
                                </th>
                                <th>已结算</th>
                                <th>在途</th>
                                <th>全退</th>
                                <th>实扣积分</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(({ group, item, draws, settled, refunded, charged }) => {
                                const code = item ? itemCode(item) : groupCode(group);
                                const preview = item ?? group.items.find((i) => i.node);
                                const title = item ? caption(item) : groupName(group);
                                const images = item ? (item.ref.kind === "image" ? draws : 0) : group.images;
                                return (
                                    <tr key={item?.key ?? group.key}>
                                        <td>
                                            <button type="button" className="shot-report-link" onClick={() => openGroup(group.key, item?.key)} title={title}>
                                                <span className="shot-art shot-thumb">{preview ? <ShotArt item={preview} compact /> : <Clapperboard className="size-4" />}</span>
                                                <span className="shot-report-name">
                                                    <b>
                                                        {code && <span className="shot-entry-code">{code}</span>}
                                                        {title}
                                                    </b>
                                                    <span>
                                                        {item ? (
                                                            <>
                                                                {item.ref.kind === "image" ? "图片" : "视频"}
                                                                {shots > 0 && ` · ${group.shot?.code ?? "独立素材"}`}
                                                            </>
                                                        ) : (
                                                            <>
                                                                图片 {group.images} 抽 · 视频 {group.videos} 抽
                                                            </>
                                                        )}
                                                    </span>
                                                </span>
                                            </button>
                                        </td>
                                        {draws > 0 ? (
                                            <>
                                                <td className="shot-draw-total">
                                                    <span className="shot-draw-scale" aria-hidden="true">
                                                        <i data-kind="image" style={{ width: `${(images / rows[0].draws) * 100}%` }} />
                                                        <i data-kind="video" style={{ width: `${((draws - images) / rows[0].draws) * 100}%` }} />
                                                    </span>
                                                    <strong>{draws}</strong>
                                                </td>
                                                <td data-label="已结算">{settled}</td>
                                                <td data-label="在途">{draws - settled - refunded}</td>
                                                <td data-label="全退">{refunded}</td>
                                                <td data-label="实扣积分">{formatCredits(charged)}</td>
                                            </>
                                        ) : (
                                            <td colSpan={5} className="text-muted-foreground">
                                                {noDrawReason(item, mineOnly)}
                                            </td>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                ) : (
                    <div className="shot-empty-stage">
                        <span className="shot-empty-art" aria-hidden="true">
                            <Image />
                            <Video />
                        </span>
                        <strong>{mineOnly ? "暂无我的生成订单" : "暂无关联的生成订单"}</strong>
                        <span>无需建镜。图片和视频按素材分别统计，只计已关联的生成订单。</span>
                    </div>
                )}
            </div>
            <p className="shot-report-note">
                <Info className="size-3.5 shrink-0" />
                <span>{mineOnly && "仅统计我的订单。"}每笔关联订单计 1 抽，含在途和全退。修改提示词后重抽会累计，上传和引用不计抽数。</span>
            </p>
        </div>
    );
}

function ShotArt({ item, compact }: { item: ShotItem; compact?: boolean }) {
    const node = item.node;
    const icon = item.ref.kind === "video" ? <Video className="size-5" /> : <Image className="size-5" />;
    const renderEmpty = (text: string) =>
        compact ? (
            icon
        ) : (
            <span className="shot-art-empty">
                {icon}
                <span>{text}</span>
            </span>
        );
    if (!node) return renderEmpty(item.saved?.canvasId ? "不在当前画布" : "暂无画面");
    const fallback = renderEmpty("暂无画面");
    if (item.ref.kind === "video") return <CanvasVideoPreviewImage node={node} alt="" fallback={fallback} />;
    if (!node.metadata?.storageKey && !node.metadata?.content) return fallback;
    return <CachedResourceImage variant={compact ? "thumbnail" : "original"} storageKey={node.metadata?.storageKey} src={node.metadata?.content} alt="" fallback={fallback} />;
}

function ShotDetail({ item, code, scope, canvasId, mineOnly, previewRecords }: { previewRecords?: Record<string, DrawRecord[]>; item: ShotItem; code?: string; scope: string; canvasId: string; mineOnly: boolean }) {
    const [page, setPage] = useState(1);
    const id = item.saved?.id;
    const title = caption(item);
    const total = item.totals;
    const draws = total?.draws ?? 0;
    const settled = total?.settled ?? 0;
    const refunded = total?.refunded ?? 0;
    const inFlight = Math.max(0, draws - settled - refunded);
    const history = useQuery({
        queryKey: ["canvas-shots", scope, canvasId, id, page, total?.draws, total?.settled, total?.refunded],
        enabled: !previewRecords && !!id && !!draws,
        queryFn: ({ signal }) => getCanvasDraws(canvasId, id!, page, signal),
        gcTime: 0,
    });
    const records = previewRecords && id ? previewRecords[id]?.slice((page - 1) * 20, page * 20) : history.data;

    return (
        <>
            <div className="shot-aside-head">
                {item.ref.kind === "video" ? <Video className="size-4 shrink-0 text-muted-foreground" /> : <Image className="size-4 shrink-0 text-muted-foreground" />}
                <h3 className="shot-aside-title" title={title}>
                    {title}
                </h3>
                {code ? <span className="shot-code-badge">{code}</span> : null}
            </div>

            <div className="shot-metrics">
                <div className="shot-metric-cell">
                    <span>{mineOnly ? "我的抽数" : "素材抽数"}</span>
                    <strong>{draws}</strong>
                </div>
                <div className="shot-metric-cell">
                    <span>实扣积分</span>
                    <strong>{formatCredits(total?.charged ?? 0)}</strong>
                </div>
            </div>

            {draws > 0 && (
                <div className="shot-kpi-split">
                    <span>已结算 {settled}</span>
                    <span aria-hidden="true">·</span>
                    <span>全退 {refunded}</span>
                    <span aria-hidden="true">·</span>
                    <span>在途 {inFlight}</span>
                </div>
            )}

            <div className="shot-ledger">
                <div className="shot-section-label">{mineOnly ? "我的抽卡明细" : "抽卡明细"}</div>
                {history.isError ? (
                    <p className="shot-error-text" role="alert">
                        {history.error.message}
                    </p>
                ) : history.isLoading ? (
                    <div className="py-6 text-center">
                        <Spin size="small" />
                    </div>
                ) : records?.length ? (
                    <div className="shot-record-list">
                        {records.map((row) => (
                            <div className="shot-record" key={row.id} title={`订单 ${row.id}`}>
                                <div className="shot-record-top">
                                    <b className="truncate" title={row.model}>
                                        {row.model}
                                    </b>
                                    <span className="shot-record-amount">{formatCredits(row.charged)}</span>
                                </div>
                                <div className="shot-record-sub">
                                    <span className="truncate">
                                        {row.member} · {new Date(row.createdAt).toLocaleString("zh-CN", { hour12: false })}
                                    </span>
                                    <span className={`shot-status is-${row.status}`}>{statusLabel[row.status] || row.status}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="shot-detail-empty">
                        <ReceiptText className="size-5" />
                        <strong>{draws ? "本页暂无明细" : noDrawReason(item, mineOnly)}</strong>
                        {!draws && !item.shotId && <span>无需建镜，抽数会单独统计</span>}
                    </div>
                )}
                {draws > 20 && (
                    <div className="shot-pagination">
                        <Pagination simple size="small" current={page} pageSize={20} total={draws} onChange={setPage} showSizeChanger={false} />
                    </div>
                )}
            </div>
        </>
    );
}
