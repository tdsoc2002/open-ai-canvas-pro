import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { App, Button, Input, Tag, Image as AntImage, Segmented } from "antd";
import { Archive, Bug, CheckCircle2, Clock, Inbox, Lightbulb, ListChecks, MessageSquare, MessageSquarePlus, Paperclip, Play, RefreshCw, X } from "@/components/ui/icons";

import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { AppModal } from "@/components/ui/product/app-modal";
import { submitFeedback, getMyFeedbacks, uploadFeedbackAttachment, type FeedbackItem, type FeedbackType, type FeedbackAttachment } from "@/services/api/feedback";
import type { GenerationTask } from "@/services/api/task-center";
import { useUserStore } from "@/stores/use-user-store";
import { currentLocale } from "@/i18n";
import { cn } from "@/lib/utils";
import { FeedbackTaskPicker, feedbackTaskTitle } from "./feedback-task-picker";

import "./feedback-modal.css";

interface FeedbackModalProps {
    open: boolean;
    onClose: () => void;
    initialTab?: "submit" | "inbox";
}

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

export function FeedbackModal({ open, onClose, initialTab = "submit" }: FeedbackModalProps) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const user = useUserStore((state) => state.user);

    const [activeTab, setActiveTab] = useState<"submit" | "inbox">(initialTab);
    const [submitting, setSubmitting] = useState(false);
    const [loadingInbox, setLoadingInbox] = useState(false);
    const [myFeedbacks, setMyFeedbacks] = useState<FeedbackItem[]>([]);

    const [content, setContent] = useState("");
    const [attachments, setAttachments] = useState<FeedbackAttachment[]>([]);
    const [uploading, setUploading] = useState(false);
    const [task, setTask] = useState<GenerationTask>();
    const [pickingTask, setPickingTask] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // Video preview modal
    const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);

    const wasOpenRef = useRef(false);

    useEffect(() => {
        const opening = open && !wasOpenRef.current;
        wasOpenRef.current = open;
        if (!opening) return;
        setActiveTab(initialTab);
    }, [open, initialTab]);

    // Fetch user inbox
    const fetchInbox = useCallback(async () => {
        if (!user) return;
        setLoadingInbox(true);
        try {
            const list = await getMyFeedbacks();
            setMyFeedbacks(list);
        } catch {
            // Silently handle if unauthenticated or network issue
        } finally {
            setLoadingInbox(false);
        }
    }, [user]);

    useEffect(() => {
        if (open && activeTab === "inbox") {
            void fetchInbox();
        }
    }, [open, activeTab, fetchInbox]);

    const uploadFiles = async (files: File[]) => {
        if (files.length === 0 || uploading || submitting || !user) return;
        if (files.length + attachments.length > MAX_ATTACHMENTS) {
            message.warning(t("account.feedback.maxAttachments"));
            return;
        }

        setUploading(true);
        try {
            for (const file of files) {
                if (file.size > MAX_ATTACHMENT_BYTES) {
                    message.error(t("account.feedback.fileTooLarge", { name: file.name }));
                    continue;
                }
                const attachment = await uploadFeedbackAttachment(file);
                setAttachments((current) => [...current, attachment]);
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("account.feedback.attachmentFailed"));
        } finally {
            setUploading(false);
        }
    };

    const handleSubmit = async () => {
        if (uploading || submitting) return;
        const description = content.trim();
        if (!description) {
            message.warning(t("account.feedback.contentRequired"));
            return;
        }

        setSubmitting(true);
        try {
            await submitFeedback(description, attachments, task?.id);
            message.success(t("account.feedback.submitted"));
            setContent("");
            setAttachments([]);
            setTask(undefined);
            setInboxFilter("active");
            setActiveTab("inbox");
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("account.feedback.submitFailed"));
        } finally {
            setSubmitting(false);
        }
    };

    const [inboxFilter, setInboxFilter] = useState<"active" | "archived">("active");

    const activeFeedbacks = myFeedbacks.filter((item) => !item.archived);
    const archivedFeedbacks = myFeedbacks.filter((item) => item.archived);
    const displayedFeedbacks = inboxFilter === "active" ? activeFeedbacks : archivedFeedbacks;
    const countWithReply = activeFeedbacks.filter((f) => Boolean(f.adminReply)).length;
    const inboxCount = activeFeedbacks.length > 0 ? activeFeedbacks.length : archivedFeedbacks.length;

    return (
        <AppModal open={open} onCancel={onClose} footer={null} title={null} closable={false} centered destroyOnHidden={false} width="min(800px, calc(100vw - 24px))" rootClassName="feedback-modal-root" className="feedback-modal" flush>
            <div className="feedback-shell">
                <header className="feedback-header">
                    <span className="feedback-header-icon" aria-hidden="true">
                        <MessageSquarePlus />
                    </span>
                    <div className="feedback-header-copy">
                        <h2>{t("account.feedback.heading")}</h2>
                    </div>
                    <SegmentedControl
                        size="sm"
                        className="feedback-tabs"
                        ariaLabel={t("account.feedback.heading")}
                        disabled={submitting}
                        value={activeTab}
                        onChange={setActiveTab}
                        options={[
                            { value: "submit", label: t("account.feedback.tabSubmit") },
                            {
                                value: "inbox",
                                label: (
                                    <span className="feedback-tab-label">
                                        {t("account.feedback.tabInboxShort")}
                                        {myFeedbacks.length > 0 ? <span className="feedback-tab-count">{inboxCount}</span> : null}
                                        {countWithReply > 0 && activeTab !== "inbox" ? <span className="feedback-tab-dot" aria-hidden="true" /> : null}
                                    </span>
                                ),
                            },
                        ]}
                    />
                    <button type="button" onClick={onClose} className="feedback-close" aria-label={t("common.close")}>
                        <X />
                    </button>
                </header>

                {activeTab === "submit" ? (
                    <form
                        className="feedback-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void handleSubmit();
                        }}
                    >
                        <div className="feedback-body feedback-compose-body">
                            <Input.TextArea
                                className="feedback-content"
                                value={content}
                                onChange={(event) => setContent(event.target.value)}
                                onPaste={(event) => {
                                    const images = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
                                    if (!images.length) return;
                                    event.preventDefault();
                                    void uploadFiles(images);
                                }}
                                placeholder={t("account.feedback.contentPlaceholder")}
                                aria-label={t("account.feedback.contentLabel")}
                                maxLength={10000}
                                readOnly={submitting}
                                required
                            />
                            {task || attachments.length > 0 ? (
                                <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                                    {task ? (
                                        <li className="feedback-reference">
                                            <ListChecks size={14} aria-hidden />
                                            <span className="truncate" title={task.id}>
                                                {feedbackTaskTitle(task)}
                                            </span>
                                            <Button size="small" type="text" htmlType="button" icon={<X size={14} />} aria-label={t("account.feedback.removeTask")} disabled={submitting} onClick={() => setTask(undefined)} />
                                        </li>
                                    ) : null}
                                    {attachments.map((attachment) => (
                                        <li className="feedback-reference" key={attachment.id}>
                                            <Paperclip size={14} aria-hidden />
                                            <span className="truncate" title={attachment.name}>
                                                {attachment.name}
                                            </span>
                                            <Button
                                                size="small"
                                                type="text"
                                                htmlType="button"
                                                icon={<X size={14} />}
                                                aria-label={t("account.feedback.removeAttachment")}
                                                disabled={submitting}
                                                onClick={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))}
                                            />
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                        </div>
                        <footer className="feedback-compose-footer">
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept=".png,.jpg,.jpeg,.webp,.gif,.bmp,.mp4,.webm,.mov,.avi,.mkv"
                                multiple
                                hidden
                                onChange={(event) => {
                                    const files = Array.from(event.currentTarget.files ?? []);
                                    event.currentTarget.value = "";
                                    void uploadFiles(files);
                                }}
                            />
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    type="text"
                                    htmlType="button"
                                    icon={<Paperclip size={16} />}
                                    loading={uploading}
                                    title={t("account.feedback.maxFileSize")}
                                    disabled={submitting || attachments.length >= MAX_ATTACHMENTS}
                                    onClick={() => fileInputRef.current?.click()}
                                >
                                    {t("account.feedback.addAttachment")}
                                </Button>
                                <Button type="text" htmlType="button" icon={<ListChecks size={16} />} disabled={submitting} onClick={() => setPickingTask(true)}>
                                    {t("account.feedback.attachTask")}
                                </Button>
                            </div>
                            <Button type="primary" htmlType="submit" loading={submitting} disabled={uploading || !content.trim()}>
                                {t("account.feedback.submit")}
                            </Button>
                        </footer>
                    </form>
                ) : (
                    /* Inbox View */
                    <div className="feedback-body space-y-3">
                        <div className="flex items-center justify-between pb-1 flex-wrap gap-2">
                            <Segmented
                                size="small"
                                value={inboxFilter}
                                onChange={(v) => setInboxFilter(v as "active" | "archived")}
                                options={[
                                    { label: t("account.feedback.filterActive", { count: activeFeedbacks.length }), value: "active" },
                                    { label: t("account.feedback.filterArchived", { count: archivedFeedbacks.length }), value: "archived" },
                                ]}
                                className="bg-muted/40 text-xs"
                            />
                            <Button size="small" icon={<RefreshCw className={cn("size-3", loadingInbox && "animate-spin")} />} onClick={() => void fetchInbox()}>
                                {t("common.refresh")}
                            </Button>
                        </div>

                        {loadingInbox && myFeedbacks.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground text-xs gap-2">
                                <Clock className="size-6 animate-pulse text-primary/60" />
                                <span>{t("account.feedback.loading")}</span>
                            </div>
                        ) : myFeedbacks.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground text-xs gap-2 border border-dashed rounded-xl border-border/60">
                                <Inbox className="size-8 text-muted-foreground/40" />
                                <span>{t("account.feedback.empty")}</span>
                                <Button size="small" type="link" onClick={() => setActiveTab("submit")}>
                                    {t("account.feedback.submitFirst")}
                                </Button>
                            </div>
                        ) : displayedFeedbacks.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-14 text-muted-foreground text-xs gap-2 border border-dashed rounded-xl border-border/60 bg-muted/10">
                                {inboxFilter === "active" ? (
                                    <>
                                        <CheckCircle2 className="size-7 text-green-500/80" />
                                        <span>{t("account.feedback.emptyActive")}</span>
                                        {archivedFeedbacks.length > 0 ? (
                                            <Button size="small" type="link" onClick={() => setInboxFilter("archived")}>
                                                {t("account.feedback.viewArchived", { count: archivedFeedbacks.length })}
                                            </Button>
                                        ) : null}
                                    </>
                                ) : (
                                    <>
                                        <Archive className="size-7 text-muted-foreground/50" />
                                        <span>{t("account.feedback.emptyArchived")}</span>
                                    </>
                                )}
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {displayedFeedbacks.map((item) => (
                                    <FeedbackInboxCard key={item.id} item={item} onPreviewVideo={(url) => setPreviewVideoUrl(url)} />
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {open && pickingTask && user ? (
                <FeedbackTaskPicker
                    userId={user.id}
                    selectedTaskId={task?.id}
                    onClose={() => setPickingTask(false)}
                    onSelect={(selectedTask) => {
                        setTask(selectedTask);
                        setPickingTask(false);
                    }}
                />
            ) : null}

            {previewVideoUrl ? (
                <AppModal open={Boolean(previewVideoUrl)} onCancel={() => setPreviewVideoUrl(null)} footer={null} width={720} title={t("account.feedback.videoPreview")}>
                    <div className="py-2">
                        <video src={previewVideoUrl} controls autoPlay className="w-full max-h-[60vh] rounded-lg bg-black" />
                    </div>
                </AppModal>
            ) : null}
        </AppModal>
    );
}

function FeedbackInboxCard({ item, onPreviewVideo }: { item: FeedbackItem; onPreviewVideo: (url: string) => void }) {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);

    let parsedAttachments: FeedbackAttachment[] = [];
    try {
        if (item.attachments) {
            parsedAttachments = JSON.parse(item.attachments);
        }
    } catch {
        parsedAttachments = [];
    }

    const typeConfig: Record<FeedbackType, { label: string; color: string; icon: typeof Bug }> = {
        bug: { label: t("account.feedback.types.bug"), color: "error", icon: Bug },
        feature: { label: t("account.feedback.types.feature"), color: "processing", icon: Lightbulb },
        improvement: { label: t("account.feedback.types.improvement"), color: "cyan", icon: Lightbulb },
        other: { label: t("account.feedback.types.other"), color: "default", icon: MessageSquare },
    };

    const statusConfig: Record<string, { label: string; tagColor: string }> = {
        pending: { label: t("account.feedback.status.pending"), tagColor: "orange" },
        processing: { label: t("account.feedback.status.processing"), tagColor: "blue" },
        resolved: { label: t("account.feedback.status.resolved"), tagColor: "green" },
        closed: { label: t("account.feedback.status.closed"), tagColor: "default" },
    };

    const typeInfo = typeConfig[item.type] || typeConfig.other;
    const statusInfo = statusConfig[item.status] || { label: item.status, tagColor: "default" };
    const TypeIcon = typeInfo.icon;

    const formattedTime = new Date(item.createdAt).toLocaleString(currentLocale(), {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });

    return (
        <div className="rounded-xl border border-border/70 bg-muted/20 p-4 transition-colors duration-150 hover:border-border space-y-3">
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                        {item.archived ? (
                            <Tag className="flex items-center gap-1 m-0 text-[var(--fs-label)] px-2 py-0.5 bg-muted/60 text-muted-foreground border-border/60">
                                <Archive className="size-3" />
                                <span>{t("account.feedback.archived")}</span>
                            </Tag>
                        ) : null}
                        <Tag color={typeInfo.color} className="flex items-center gap-1 m-0 text-[var(--fs-label)] px-2 py-0.5">
                            <TypeIcon className="size-3" />
                            <span>{typeInfo.label}</span>
                        </Tag>
                        <Tag color={statusInfo.tagColor} className="m-0 text-[var(--fs-label)] px-2 py-0.5 font-medium">
                            {statusInfo.label}
                        </Tag>
                        <span className="text-[var(--fs-label)] text-muted-foreground/60">{formattedTime}</span>
                    </div>
                    <h4 className="text-sm font-semibold text-foreground pt-1">{item.title}</h4>
                </div>

                <Button size="small" type="text" onClick={() => setExpanded(!expanded)} className="text-xs text-muted-foreground">
                    {expanded ? t("account.feedback.collapse") : t("account.layout.banner.details")}
                </Button>
            </div>

            {/* Brief / Expanded Content */}
            <div className="text-xs text-foreground/80 leading-relaxed whitespace-pre-wrap">{expanded ? item.content : item.content.length > 120 ? `${item.content.slice(0, 120)}...` : item.content}</div>

            {item.taskId ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <ListChecks size={14} aria-hidden />
                    {t("account.feedback.relatedTask")}
                    <code className="break-all text-foreground">{item.taskId}</code>
                </div>
            ) : null}

            {/* Attachments preview */}
            {parsedAttachments.length > 0 ? (
                <div className="flex items-center gap-2 flex-wrap pt-1">
                    <span className="text-[var(--fs-label)] text-muted-foreground flex items-center gap-1">
                        <Paperclip className="size-3" />
                        <span>{t("account.feedback.attachmentCount", { count: parsedAttachments.length })}</span>
                    </span>
                    {parsedAttachments.map((att) => (
                        <div key={att.id} className="inline-flex items-center gap-2 rounded bg-muted/40 px-2 py-1 text-[var(--fs-label)] border border-border/40">
                            {att.type === "image" ? (
                                <AntImage src={att.url} alt={att.name} width={18} height={18} className="rounded object-cover" />
                            ) : (
                                <button type="button" onClick={() => onPreviewVideo(att.url)} className="text-primary hover:underline flex items-center gap-1">
                                    <Play className="size-3 fill-current" />
                                    <span>{t("account.feedback.video")}</span>
                                </button>
                            )}
                            <span className="max-w-[140px] truncate" title={att.name}>
                                {att.name}
                            </span>
                        </div>
                    ))}
                </div>
            ) : null}

            {/* Admin Reply Highlight Box */}
            {item.adminReply ? (
                <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3 text-xs space-y-2 mt-2">
                    <div className="flex items-center justify-between text-blue-500 dark:text-blue-400 font-semibold text-[var(--fs-label)]">
                        <span className="flex items-center gap-2">
                            <CheckCircle2 className="size-3.5" />
                            <span>{t("account.feedback.reply")}</span>
                        </span>
                        {item.repliedAt ? <span className="font-normal opacity-80 text-[var(--fs-label)]">{new Date(item.repliedAt).toLocaleString(currentLocale(), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</span> : null}
                    </div>
                    <p className="text-foreground/90 whitespace-pre-wrap leading-relaxed">{item.adminReply}</p>
                </div>
            ) : null}
        </div>
    );
}
