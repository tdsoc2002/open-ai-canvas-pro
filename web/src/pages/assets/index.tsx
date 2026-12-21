import { workspacePath, workspaceTeamId } from "@/lib/workspace-routes";
import { uploadImage } from "@/services/image-storage";
import { accountFileStorageUsageQueryKey } from "@/lib/account-storage-usage";
import { readFileAsDataUrl, readImageMeta, formatBytes } from "@/lib/image-utils";
import { uploadMediaFile } from "@/services/file-storage";
import { exportAssets, readAssetPackage } from "./asset-transfer";
import { WorkspacePage, CollectionGrid, PaginationBar } from "@/components/layout/workspace-page";
import { Trash2, RotateCcw, Plus, Images, FolderOpen, FileUp, Upload, Download, MoreHorizontal, LayoutGrid, AlertTriangle, ShieldCheck, HardDrive, SlidersHorizontal } from "@/components/ui/icons";
import { ListSearchInput } from "@/components/ui/base/list-search-input";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { AssetFilterGroup, AssetsBatchBar, AssetsEmptyState, AssetPreviewModal } from "./asset-library-panels";
import { AssetFolderFilter } from "./asset-folder-filter";
import { openStoragePurchase } from "@/lib/workspace-storage";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceNoResultsState, WorkspaceState } from "@/components/layout/workspace-state";
import { AssetCard } from "./asset-library-cards";
import { resourceStorageTitle, resourceStorageLabel } from "@/lib/canvas/resource-storage-status";
import { AssetBatchUploadModal } from "./asset-batch-upload-modal";
import { AssetRenameModal } from "./asset-rename-modal";
import { assetGridCardMinWidth, type AssetGridDensity, assetGridDensityOptions, parseAssetGridDensity } from "./asset-grid-density";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Form, Popconfirm, Popover, Button, Checkbox, Dropdown, Input, Space, Tag, Typography, Progress } from "antd";
import { createOfficialAssetRecommendation } from "@/services/api/official-asset-recommendations";
import { ensureAssetAvailableForRecommendation } from "@/services/user-data-sync";
import { useNavigate, useOutletContext } from "react-router";
import { canManageTeamAssets, type TeamSummary } from "@/services/api/teams";
import { useTranslation } from "react-i18next";
import { translate } from "@/i18n";
import { ArkCertifyModal } from "./ark-certify-modal";
import { arkPortraitOverviewQueryKey, getArkPortraitOverview } from "@/services/api/ark-portraits";
import { useArkLibraryReconcile } from "@/hooks/use-ark-library-reconcile";
import { useCopyText } from "@/hooks/use-copy-text";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { pendingLibraryChange } from "@/lib/asset-remote-sync";
import { arkLibraryProgressMap } from "@/lib/ark-assets";
import { ARK_ASSET_CATEGORY, ASSET_ASSIGNABLE_CATEGORY_OPTIONS, ASSET_CATEGORY_LABELS, ASSET_CATEGORY_OPTIONS, defaultAssetCategoryForKind, normalizeAssetCategory } from "@/lib/asset-category";
import { downloadBrowserMedia } from "@/services/browser-download";
import { flushAssetStorePersistence, useAssetStore, type AssetCategory, type AssetKind, type ImageAsset, type NewAsset } from "@/stores/use-asset-store";
import {
    cancelPendingLibraryUploads,
    changeTeamAssetStatusWithSync,
    loadAssetLibraryPage,
    loadAssetsForExport,
    loadAssetsForUse,
    saveRemoteAssetNow,
    saveRemoteUserDataNow,
    localSavedRemotePendingMessage,
    deleteAssetsWithRemoteSync,
    deleteAssetWithRemoteSync,
} from "@/services/user-data-sync";
import { useUserStore } from "@/stores/use-user-store";
import { createAssetFolder, deleteAssetFolder, listAssetFolders, listRemoteAssetsPage, updateAssetFolder, type AssetFolder, moveRemoteAssetsToFolder } from "@/services/api/user-data";
import { assetCountMap, assetSearchText, readAssetGridDensity } from "./asset-library-format";
import { ASSET_GRID_DENSITY_KEY, type LibraryAsset } from "./asset-library-format";
import { selectAssetIds } from "./asset-library-selection";
import { TeamAssetShareModal } from "@/components/assets/team-asset-share-modal";
import { isAssetInLibrary } from "@/lib/asset-library-membership";
import { getActiveUserScope } from "@/lib/user-scope";
import "./asset-library-layout.css";

export { ASSET_GRID_DENSITY_KEY, type LibraryAsset, assetKindIcons } from "./asset-library-format";

type AssetFormValues = {
    kind: AssetKind;
    category: AssetCategory;
    title: string;
    coverUrl: string;
    image: { data: ImageAsset["data"]; file?: File };
    tags: string[];
    source?: string;
    note?: string;
    content?: string;
    arkAssetId?: string;
};

const kindOptions = [
    {
        get label() {
            return translate("library.assets.kind.all");
        },
        value: "all",
    },
    {
        get label() {
            return translate("library.assets.kind.text");
        },
        value: "text",
    },
    {
        get label() {
            return translate("library.assets.kind.image");
        },
        value: "image",
    },
    {
        get label() {
            return translate("library.assets.kind.video");
        },
        value: "video",
    },
    {
        get label() {
            return translate("library.assets.kind.audio");
        },
        value: "audio",
    },
    {
        get label() {
            return translate("library.assets.kind.model");
        },
        value: "model",
    },
    {
        get label() {
            return translate("library.assets.kind.entity");
        },
        value: "entity",
    },
];

const categoryOptions = [
    {
        get label() {
            return translate("library.assets.allCategories");
        },
        value: "all",
    },
    ...ASSET_CATEGORY_OPTIONS,
];
// 方舟认证分类只能由认证结果写入：未认证素材从可选分类里排除，已认证素材只展示锁定的方舟认证分类。
const arkLockedCategoryOptions = [{ label: ASSET_CATEGORY_LABELS[ARK_ASSET_CATEGORY], value: ARK_ASSET_CATEGORY }];
const ASSET_LIBRARY_QUERY_KEY = ["asset-library"] as const;
const ASSET_FOLDER_QUERY_KEY = ["asset-folders"] as const;
type AssetFolderFilter = "all" | "uncategorized" | string;

export default function AssetsPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const team = useOutletContext<TeamSummary | undefined>();
    const [certifyingAsset, setCertifyingAsset] = useState<ImageAsset | null>(null);
    const queryClient = useQueryClient();
    const copyText = useCopyText();
    const [form] = Form.useForm<AssetFormValues>();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const assetInputRef = useRef<HTMLInputElement>(null);
    const modelInputRef = useRef<HTMLInputElement>(null);
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);

    const updateAsset = useAssetStore((state) => state.updateAsset);
    const userId = useUserStore((state) => state.user?.id || "");
    const teamsEnabled = useUserStore((state) => state.features.teamsEnabled) && !workspaceTeamId;
    const retentionDays = useUserStore((state) => (workspaceTeamId ? 0 : (state.runtimeLimits.recycleBinRetentionDays ?? 30)));
    // 方舟审核由服务端定时刷新；有审核中的素材时降频轮询概览，让认证角标跟上结果。
    const arkQuery = useQuery({
        queryKey: arkPortraitOverviewQueryKey,
        queryFn: ({ signal }) => getArkPortraitOverview(signal),
        enabled: Boolean(userId) && !workspaceTeamId,
        staleTime: 60_000,
        refetchInterval: (query) => (query.state.data?.groups.some((group) => group.owned && group.assets.some((asset) => asset.status === "processing")) ? 30_000 : false),
    });
    const arkEnabled = Boolean(arkQuery.data?.enabled);
    const arkProgress = useMemo(() => arkLibraryProgressMap(arkQuery.data), [arkQuery.data]);
    useArkLibraryReconcile(arkQuery.data);
    const [viewMode, setViewMode] = useState<"library" | "trash">("library");
    const canPurge = !workspaceTeamId || (viewMode === "trash" && canManageTeamAssets(team));
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
    const [categoryFilter, setCategoryFilter] = useState<AssetCategory | "all">("all");
    const [folderFilter, setFolderFilter] = useState<AssetFolderFilter>("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(40);
    const [gridDensity, setGridDensity] = useState<AssetGridDensity>(readAssetGridDensity);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [editingAsset, setEditingAsset] = useState<LibraryAsset | null>(null);
    const [renamingAsset, setRenamingAsset] = useState<LibraryAsset | null>(null);
    const [isAssetOpen, setIsAssetOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<LibraryAsset | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<LibraryAsset | null>(null);
    const [archivingAsset, setArchivingAsset] = useState<LibraryAsset | null>(null);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [selectedArchivable, setSelectedArchivable] = useState(new Set<string>());
    const [teamShareIds, setTeamShareIds] = useState<string[] | null>(null);
    const [selecting, setSelecting] = useState(false);
    const selectionAnchor = useRef<string | undefined>(undefined);
    const [batchWorking, setBatchWorking] = useState(false);
    const [batchDeletion, setBatchDeletion] = useState<{ local: string[]; remote: string[] } | null>(null);
    const [batchArchiveOpen, setBatchArchiveOpen] = useState(false);
    const [batchUploadOpen, setBatchUploadOpen] = useState(false);
    const [folderEditor, setFolderEditor] = useState<AssetFolder | "new" | null>(null);
    const [folderName, setFolderName] = useState("");
    const [folderSaving, setFolderSaving] = useState(false);
    const [recommendAsset, setRecommendAsset] = useState<LibraryAsset | null>(null);
    const [recommendConsent, setRecommendConsent] = useState(false);
    const [recommendNote, setRecommendNote] = useState("");
    const [recommendSaving, setRecommendSaving] = useState(false);

    const [formKind, setFormKind] = useState<AssetKind>("text");
    const image = Form.useWatch("image", form);
    const imageDraft = image?.data;
    const imageFile = image?.file;
    const [assetSaving, setAssetSaving] = useState(false);
    const [draftFileRead, setDraftFileRead] = useState<AbortController | null>(null);
    const [imageUploadProgress, setImageUploadProgress] = useState<{ phase: "uploading" | "confirming"; percent?: number } | null>(null);
    const imageUploading = imageUploadProgress !== null;
    const coverUrl = Form.useWatch("coverUrl", form)?.trim() || "";
    const previewUrl = coverUrl || (formKind === "image" ? imageDraft?.dataUrl : undefined);
    const title = Form.useWatch("title", form) || "";
    const tags = Form.useWatch("tags", form) || [];
    const content = Form.useWatch("content", form) || "";
    const debouncedKeyword = useDebouncedValue(keyword.trim(), 250);
    const activeFolderId = folderFilter !== "all" && folderFilter !== "uncategorized" ? folderFilter : undefined;
    const hasActiveFilters = Boolean(keyword.trim() || kindFilter !== "all" || categoryFilter !== "all" || folderFilter !== "all");

    const foldersQuery = useQuery({
        queryKey: [...ASSET_FOLDER_QUERY_KEY, { userId, workspaceTeamId }],
        queryFn: () => listAssetFolders(),
        enabled: Boolean(userId),
    });
    const folders = foldersQuery.data?.folders || [];

    const allLibraryAssets = useMemo(() => assets.filter(isAssetInLibrary), [assets]);
    const activeAssets = useMemo(() => allLibraryAssets.filter((asset) => asset.status !== "archived"), [allLibraryAssets]);
    const trashAssets = useMemo(() => allLibraryAssets.filter((asset) => asset.status === "archived"), [allLibraryAssets]);
    const validAssets = viewMode === "trash" ? trashAssets : activeAssets;
    const filteredAssets = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return validAssets.filter((asset) => {
            if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
            if (categoryFilter !== "all" && (asset.category || "other") !== categoryFilter) return false;
            if (folderFilter === "uncategorized" && asset.folderId) return false;
            if (folderFilter !== "all" && folderFilter !== "uncategorized" && asset.folderId !== folderFilter) return false;
            if (!query) return true;
            return assetSearchText(asset).includes(query);
        });
    }, [validAssets, keyword, kindFilter, categoryFilter, folderFilter]);

    const assetPageQuery = useQuery({
        queryKey: [...ASSET_LIBRARY_QUERY_KEY, { userId, workspaceTeamId, viewMode }, page, pageSize, kindFilter, categoryFilter, folderFilter, debouncedKeyword] as const,
        queryFn: ({ signal }) =>
            loadAssetLibraryPage({
                page,
                pageSize,
                status: viewMode === "trash" ? "archived" : "active",
                kind: kindFilter === "all" ? undefined : kindFilter,
                category: categoryFilter === "all" ? undefined : categoryFilter,
                folderId: activeFolderId,
                uncategorized: folderFilter === "uncategorized",
                query: debouncedKeyword || undefined,
                signal,
            }),
        enabled: Boolean(userId),
        // 回收站与正常库的卡片操作不同，切换视图时不能拿旧视图的素材占位。
        placeholderData: (previous, query) => (query?.queryKey[1].userId === userId && query.queryKey[1].workspaceTeamId === workspaceTeamId && query.queryKey[1].viewMode === viewMode ? previous : undefined),
    });

    const localVisibleAssets = useMemo(() => {
        const start = (page - 1) * pageSize;
        return filteredAssets.slice(start, start + pageSize);
    }, [filteredAssets, page, pageSize]);
    // 远端成功且本页有可展示素材时用远端。真正的空结果保持空页。
    // 仅在「远端空、本地仍有筛选结果」或「远端总数>0 但本页全是被排除的 entity」时回退本地。
    const remotePageAssets = useMemo(() => assetPageQuery.data?.assets || [], [assetPageQuery.data?.assets]);
    const remoteTotal = assetPageQuery.data?.total ?? 0;
    const remoteReady = assetPageQuery.isSuccess && assetPageQuery.data !== undefined;
    const preferLocalUnsynced = remoteReady && remoteTotal === 0 && localVisibleAssets.length > 0;
    const remoteEntityOnlyPage = remoteReady && remotePageAssets.length === 0 && remoteTotal > 0;
    const useRemotePage = remoteReady && !preferLocalUnsynced && !remoteEntityOnlyPage && (remotePageAssets.length > 0 || remoteTotal === 0);
    const pendingUploads = useMemo(() => filteredAssets.filter((asset) => asset.pendingLibraryUpload), [filteredAssets]);
    const visibleAssets = useMemo(() => {
        if (!useRemotePage) return localVisibleAssets;
        if (!pendingUploads.length) return remotePageAssets;
        if (page !== 1) {
            const pending = new Map(pendingUploads.map((asset) => [asset.id, asset]));
            return remotePageAssets.map((asset) => pending.get(asset.id) ?? asset);
        }
        const pendingIds = new Set(pendingUploads.map((asset) => asset.id));
        return [...pendingUploads, ...remotePageAssets.filter((asset) => !pendingIds.has(asset.id))];
    }, [useRemotePage, remotePageAssets, localVisibleAssets, page, pendingUploads]);
    const visibleAssetIds = useMemo(() => visibleAssets.map((asset) => asset.id), [visibleAssets]);
    const archivableIds = new Set(assetPageQuery.data?.archivableIds);
    const canArchive = (id: string) => !workspaceTeamId || (visibleAssetIds.includes(id) ? archivableIds.has(id) : selectedArchivable.has(id));
    const selectAssets = (ids: string[]) => {
        setSelectedIds(ids);
        if (workspaceTeamId) setSelectedArchivable(new Set(ids.filter(canArchive)));
    };
    const canArchiveSelection = selectedIds.every(canArchive);
    const pendingIds = useMemo(() => new Set(validAssets.filter((asset) => asset.pendingLibraryUpload).map((asset) => asset.id)), [validAssets]);
    const hasPendingEdit = validAssets.some((asset) => asset.pendingLibraryBaseUpdatedAt && selectedIds.includes(asset.id));
    const allFilteredSelected = visibleAssetIds.length > 0 && visibleAssetIds.every((id) => selectedIds.includes(id));
    const selectionMode = selecting || selectedIds.length > 0;
    const totalAssets = useRemotePage ? remoteTotal : filteredAssets.length;
    // 分面统计属于整个库，不随当前页是否有匹配项切换口径。待同步图片尚未计入服务端统计。
    const { kindCounts, categoryCounts, folderCounts } = useMemo(() => {
        const facets = assetPageQuery.data;
        const remoteIds = new Set(facets?.assets.map((asset) => asset.id));
        const local = facets ? validAssets.filter((asset) => asset.pendingLibraryUpload && !remoteIds.has(asset.id)) : validAssets;
        const kinds = { ...facets?.kindCounts };
        const categories = { ...facets?.categoryCounts };
        const folderCounts = { ...facets?.folderCounts };
        for (const asset of local) {
            const category = asset.category || "other";
            const folder = asset.folderId ?? "";
            kinds[asset.kind] = (kinds[asset.kind] ?? 0) + 1;
            categories[category] = (categories[category] ?? 0) + 1;
            folderCounts[folder] = (folderCounts[folder] ?? 0) + 1;
        }
        return {
            kindCounts: assetCountMap(kindOptions, kinds),
            categoryCounts: assetCountMap(categoryOptions, categories),
            folderCounts,
        };
    }, [assetPageQuery.data, validAssets]);

    function resetFilters() {
        setKeyword("");
        setKindFilter("all");
        setCategoryFilter("all");
        setFolderFilter("all");
        setPage(1);
    }

    function openTrash() {
        resetFilters();
        setSelectedIds([]);
        setViewMode("trash");
    }

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(totalAssets / pageSize));
        setPage((value) => Math.min(value, maxPage));
    }, [pageSize, totalAssets]);

    useEffect(() => {
        window.localStorage.setItem(ASSET_GRID_DENSITY_KEY, String(gridDensity));
    }, [gridDensity]);

    useEffect(() => {
        setSelectedIds([]);
        setBatchDeletion(null);
        setDeletingAsset(null);
        setSelecting(false);
        selectionAnchor.current = undefined;
    }, [userId, viewMode, keyword, kindFilter, categoryFilter, folderFilter]);

    const selectAsset = (id: string, selected: boolean, range = false) => {
        if (batchWorking || assetPageQuery.isFetching) return;
        setSelecting(true);
        const anchorId = range ? selectionAnchor.current : undefined;
        selectAssets(selectAssetIds(selectedIds, visibleAssetIds, id, selected, anchorId));
        selectionAnchor.current = id;
    };

    const folderSelectOptions = useMemo(() => [{ label: t("library.assets.uncategorized"), value: "" }, ...folders.map((folder) => ({ label: folder.name, value: folder.id }))], [folders, t]);

    const invalidateAssetLibrary = async () => {
        await Promise.all([queryClient.invalidateQueries({ queryKey: ASSET_LIBRARY_QUERY_KEY }), queryClient.invalidateQueries({ queryKey: ASSET_FOLDER_QUERY_KEY })]);
    };

    const confirmLibrarySave = async (scope: string, sync: Promise<void>, success: string, local = t("library.assets.savedLocal")) => {
        try {
            await sync;
            if (scope !== getActiveUserScope()) return;
            await invalidateAssetLibrary();
            if (scope === getActiveUserScope()) message.success(success);
        } catch (error) {
            if (scope === getActiveUserScope()) message.warning(localSavedRemotePendingMessage(local, error));
        }
    };

    const retryUpload = async (id: string) => {
        if (batchWorking) return;
        setBatchWorking(true);
        try {
            await saveRemoteAssetNow(id);
            await invalidateAssetLibrary();
            message.success("素材已同步");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材同步失败");
        } finally {
            setBatchWorking(false);
        }
    };

    const saveFolder = async () => {
        const name = folderName.trim();
        if (!name || !folderEditor) return;
        setFolderSaving(true);
        try {
            if (folderEditor === "new") await createAssetFolder(name);
            else await updateAssetFolder(folderEditor.id, name);
            setFolderEditor(null);
            setFolderName("");
            await invalidateAssetLibrary();
            message.success(folderEditor === "new" ? t("library.assets.folder.created") : t("library.assets.folder.renamed"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.folder.saveFailed"));
        } finally {
            setFolderSaving(false);
        }
    };

    const removeFolder = async (folder: AssetFolder) => {
        try {
            await deleteAssetFolder(folder.id);
            for (const asset of useAssetStore.getState().assets) {
                if (asset.folderId === folder.id) updateAsset(asset.id, { folderId: undefined });
            }
            await flushAssetStorePersistence();
            if (folderFilter === folder.id) setFolderFilter("all");
            setPage(1);
            await invalidateAssetLibrary();
            message.success(t("library.assets.folder.deleted", { name: folder.name }));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.folder.deleteFailed"));
            throw error;
        }
    };

    const moveAssetToFolder = async (asset: LibraryAsset, folderId: string) => {
        if (folderId === (asset.folderId ?? "")) return;
        if (asset.pendingLibraryUpload) {
            message.warning("请先在素材卡片上重试同步，再移动分类");
            return;
        }
        try {
            await moveRemoteAssetsToFolder([asset.id], folderId);
            updateAsset(asset.id, { folderId: folderId || undefined });
            await flushAssetStorePersistence();
            setSelectedIds([]);
            await invalidateAssetLibrary();
            message.success(t("library.assets.moved", { count: 1 }));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.moveFailed"));
        }
    };

    const openCreate = () => {
        setEditingAsset(null);
        form.setFieldValue("image", undefined);
        setFormKind("text");
        form.setFieldsValue({ kind: "text", category: "other", title: "", coverUrl: "", tags: [], source: "手动添加", note: "", content: "", arkAssetId: "" });
        setIsAssetOpen(true);
    };

    const openEdit = async (asset: LibraryAsset) => {
        let editableAsset = useAssetStore.getState().assets.find((item) => item.id === asset.id);
        // 服务端会直接改写素材（方舟认证通过后移入「方舟认证」分类）；列表里的版本更新时先刷新本机副本，避免拿旧版本编辑。
        const remoteNewer = Boolean(editableAsset && Date.parse(asset.updatedAt) > Date.parse(editableAsset.updatedAt));
        if (!editableAsset || (remoteNewer && !editableAsset.pendingLibraryUpload)) {
            try {
                // 分页卡片是轻量 DTO，编辑前补齐完整记录，避免保存时覆盖远端 metadata。
                await loadAssetsForUse([asset.id], remoteNewer ? { refresh: true } : undefined);
                editableAsset = useAssetStore.getState().assets.find((item) => item.id === asset.id);
            } catch (error) {
                message.error(error instanceof Error ? error.message : t("library.assets.detailFailed"));
                return;
            }
        }
        if (!editableAsset) {
            message.error(t("library.assets.detailFailed"));
            return;
        }
        setEditingAsset(editableAsset);
        setFormKind(editableAsset.kind);
        form.setFieldValue("image", editableAsset.kind === "image" ? { data: editableAsset.data } : undefined);
        form.setFieldsValue({
            kind: editableAsset.kind,
            category: editableAsset.category || "other",
            title: editableAsset.title,
            coverUrl: editableAsset.kind === "image" && editableAsset.coverUrl === editableAsset.data.dataUrl ? "" : editableAsset.coverUrl,
            tags: editableAsset.tags || [],
            source: editableAsset.source,
            note: editableAsset.note,
            content: editableAsset.kind === "text" ? editableAsset.data.content : "",
            arkAssetId: editableAsset.arkAssetId || "",
        });
        setIsAssetOpen(true);
    };

    const ensureAssetsInStore = async (assetIds: string[]) => {
        const missingIds = assetIds.filter((id) => !useAssetStore.getState().assets.some((asset) => asset.id === id));
        if (missingIds.length) await loadAssetsForUse(missingIds);
    };

    const saveAsset = async (values: AssetFormValues) => {
        if (assetSaving || draftFileRead) return;
        setAssetSaving(true);
        const scope = getActiveUserScope();
        let savedId = editingAsset?.id;
        try {
            let imageData = values.image?.data;
            if (values.kind === "image" && values.image.file) {
                setImageUploadProgress({ phase: "uploading", percent: 0 });
                const image = await uploadImage(values.image.file);
                if (scope !== getActiveUserScope()) return;
                setImageUploadProgress({ phase: "confirming" });
                imageData = { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType };
                form.setFieldValue("image", { data: imageData });
                void queryClient.invalidateQueries({ queryKey: accountFileStorageUsageQueryKey });
            }

            // 方舟认证绑定认证时的图片文件：换图后认证失效，恢复认证前的分类，之后可以重新提交认证。
            const certification = editingAsset?.arkCertification;
            const previousStorageKey = editingAsset?.kind === "image" ? editingAsset.data.storageKey : undefined;
            const certificationLost = Boolean(certification && values.kind === "image" && imageData && imageData.storageKey !== previousStorageKey);
            const keptCertification = certification && !certificationLost ? certification : undefined;
            const restoredCategory = normalizeAssetCategory(certification?.previousCategory, defaultAssetCategoryForKind(values.kind));
            const base = {
                ...(userId ? pendingLibraryChange(editingAsset ?? undefined) : {}),
                title: values.title.trim(),
                category: certificationLost ? (restoredCategory === ARK_ASSET_CATEGORY ? defaultAssetCategoryForKind(values.kind) : restoredCategory) : keptCertification ? ARK_ASSET_CATEGORY : values.category,
                folderId: editingAsset ? editingAsset.folderId : activeFolderId,
                status: editingAsset?.status || ("confirmed" as const),
                primaryVersionId: editingAsset?.primaryVersionId,
                coverUrl: values.coverUrl?.trim() || (values.kind === "image" ? imageData.dataUrl : ""),
                tags: values.tags || [],
                source: values.source?.trim(),
                note: values.note?.trim(),
                arkAssetId: keptCertification ? editingAsset?.arkAssetId : certificationLost ? undefined : values.arkAssetId?.trim() || undefined,
                arkCertification: keptCertification,
                metadata: { ...(editingAsset?.metadata || { source: "manual" }), librarySaved: true },
            };

            let asset: NewAsset;
            if (values.kind === "text") {
                asset = { ...base, kind: "text", data: { content: (values.content || "").trim() } };
            } else {
                asset = { ...base, kind: "image", data: imageData };
            }

            if (savedId) updateAsset(savedId, asset);
            else savedId = addAsset(asset);
            await flushAssetStorePersistence();
            if (scope !== getActiveUserScope()) return;
            if (!editingAsset) setPage(1);
            await confirmLibrarySave(scope, saveRemoteAssetNow(savedId), editingAsset ? t("library.assets.updated") : t("library.assets.saved"), editingAsset ? t("library.assets.updatedLocal") : undefined);
            setIsAssetOpen(false);
        } catch (error) {
            if (scope !== getActiveUserScope()) return;
            // addAsset 已经更新内存，缓存写入失败后重试必须复用这条记录。
            if (savedId && !editingAsset) setEditingAsset(useAssetStore.getState().assets.find((item) => item.id === savedId) ?? null);
            message.error(error instanceof Error ? error.message : String(error));
        } finally {
            setAssetSaving(false);
            setImageUploadProgress(null);
        }
    };

    const readDraftFile = async (target: "cover" | "image", file?: File) => {
        if (!file || (target === "image" && !file.type.startsWith("image/")) || assetSaving || draftFileRead) return;
        const controller = new AbortController();
        setDraftFileRead(controller);
        try {
            const dataUrl = await readFileAsDataUrl(file);
            if (controller.signal.aborted) return;
            if (target === "cover") {
                form.setFieldValue("coverUrl", dataUrl);
                return;
            }
            const meta = await readImageMeta(dataUrl, controller.signal);
            if (controller.signal.aborted) return;
            const draft = { dataUrl, storageKey: "", width: meta.width, height: meta.height, bytes: file.size, mimeType: file.type || meta.mimeType };
            form.setFieldValue("image", { data: draft, file });
            if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
        } catch (error) {
            if (!controller.signal.aborted) message.error(error instanceof Error ? error.message : t("library.assets.imageReadFailed"));
        } finally {
            if (!controller.signal.aborted) setDraftFileRead(null);
        }
    };

    const readModelFile = async (file?: File) => {
        if (!file || !/\.(glb|gltf)$/i.test(file.name)) return;
        const scope = getActiveUserScope();
        try {
            const uploaded = await uploadMediaFile(file, "model");
            if (scope !== getActiveUserScope()) return;
            void queryClient.invalidateQueries({ queryKey: accountFileStorageUsageQueryKey });
            const id = addAsset({
                kind: "model",
                title: file.name.replace(/\.(glb|gltf)$/i, ""),
                folderId: activeFolderId,
                coverUrl: "",
                tags: ["3D模型"],
                source: "手动上传",
                data: { url: uploaded.url, storageKey: uploaded.storageKey, bytes: uploaded.bytes, mimeType: uploaded.mimeType, fileName: file.name },
                metadata: { source: "manual", librarySaved: true },
            });
            await flushAssetStorePersistence();
            if (scope !== getActiveUserScope()) return;
            if (uploaded.pendingRemoteUpload) {
                message.warning(uploaded.remoteUploadError ? t("library.assets.modelPendingWithError", { error: uploaded.remoteUploadError }) : t("library.assets.modelPending"));
                return;
            }
            await confirmLibrarySave(scope, saveRemoteAssetNow(id), t("library.assets.modelSaved"));
        } catch (error) {
            if (scope === getActiveUserScope()) message.error(error instanceof Error ? error.message : String(error));
        }
    };

    const copyAssetText = async (asset: LibraryAsset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, t("library.assets.textCopied"));
    };

    const downloadImage = async (asset: LibraryAsset) => {
        if (asset.kind !== "image" && asset.kind !== "video" && asset.kind !== "audio" && asset.kind !== "model") return;
        const url = asset.kind === "image" ? asset.data.dataUrl : asset.data.url;
        const extension = asset.kind === "model" ? asset.data.fileName.split(".").pop() || "glb" : asset.data.mimeType.split("/")[1] || "png";
        try {
            await downloadBrowserMedia({ storageKey: asset.data.storageKey, url, fileName: `${asset.title || "asset"}.${extension}` });
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.downloadFailed"));
        }
    };

    const collectAllAssetIds = async (status: "active" | "archived", action: "export" | "delete") => {
        if (!userId)
            return useAssetStore
                .getState()
                .assets.filter((asset) => isAssetInLibrary(asset) && (asset.status === "archived") === (status === "archived"))
                .map((asset) => asset.id);
        // 清空前固定完整集合，避免删除期间翻页漏项。导出可以读取本机原件，不强制上传。
        if (action === "delete") {
            await flushAssetStorePersistence();
            await saveRemoteUserDataNow([]);
        }
        const ids = new Set<string>(action === "export" ? pendingIds : []);
        for (let currentPage = 1; ; currentPage++) {
            if (useUserStore.getState().user?.id !== userId) throw new Error(t("library.assets.accountSwitched"));
            const result = await listRemoteAssetsPage({ page: currentPage, pageSize, status });
            if (useUserStore.getState().user?.id !== userId) throw new Error(t("library.assets.accountSwitched"));
            for (const asset of result.assets) ids.add(asset.id);
            if (!result.hasMore) return [...ids];
        }
    };

    const submitRecommendation = async () => {
        if (!recommendAsset || !userId || workspaceTeamId || recommendSaving) return;
        const scope = getActiveUserScope();
        if (!recommendConsent) {
            message.error("请先确认素材使用授权");
            return;
        }
        setRecommendSaving(true);
        try {
            try {
                await ensureAssetAvailableForRecommendation(recommendAsset.id);
            } catch (error) {
                throw new Error(`素材尚未同步到云端，推荐未提交：${error instanceof Error ? error.message : "请检查网络后重试"}`);
            }
            if (scope !== getActiveUserScope()) return;
            const result = await createOfficialAssetRecommendation({ assetId: recommendAsset.id, note: recommendNote.trim() || undefined, consentVersion: "commercial-use-v1" });
            if (scope !== getActiveUserScope()) return;
            if (result.consentVersion !== "commercial-use-v1" || !result.consentAt) throw new Error("推荐已提交，但服务尚未记录授权；请联系管理员升级服务后退回并重新提交");
            message.success("已提交官方素材推荐，等待管理员审核");
            setRecommendAsset(null);
            setRecommendNote("");
            void invalidateAssetLibrary();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "提交官方素材推荐失败");
        } finally {
            setRecommendSaving(false);
        }
    };

    const exportAllAssets = async () => {
        if (batchWorking) return;
        setBatchWorking(true);
        try {
            const ids = await collectAllAssetIds(viewMode === "trash" ? "archived" : "active", "export");
            if (!ids.length) {
                message.warning(t("library.assets.nothingToExport"));
                return;
            }
            await exportAssets(await loadAssetsForExport(ids, userId));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.exportFailed"));
        } finally {
            setBatchWorking(false);
        }
    };

    const importAssetZip = async (file?: File) => {
        if (!file) return;
        const scope = getActiveUserScope();
        try {
            const importedAssets = await readAssetPackage(file);
            if (scope !== getActiveUserScope()) return;
            importedAssets.forEach((asset) => {
                const payload = { ...asset, metadata: { ...asset.metadata, librarySaved: true } } as Record<string, unknown>;
                delete payload.id;
                delete payload.createdAt;
                delete payload.updatedAt;
                // 方舟认证属于原素材与原账号，导入的副本不带认证：去掉认证记录与平台写入的方舟素材 ID，并恢复认证前的分类。
                if (asset.arkCertification || asset.category === ARK_ASSET_CATEGORY) {
                    const restored = normalizeAssetCategory(asset.arkCertification?.previousCategory, defaultAssetCategoryForKind(asset.kind));
                    payload.category = restored === ARK_ASSET_CATEGORY ? defaultAssetCategoryForKind(asset.kind) : restored;
                    if (asset.arkCertification) delete payload.arkAssetId;
                    delete payload.arkCertification;
                }
                addAsset(payload as Parameters<typeof addAsset>[0]);
            });
            await flushAssetStorePersistence();
            if (scope !== getActiveUserScope()) return;
            await confirmLibrarySave(scope, saveRemoteUserDataNow([]), t("library.assets.imported", { count: importedAssets.length }));
        } catch (error) {
            if (scope === getActiveUserScope()) message.error(error instanceof Error && !(error instanceof SyntaxError) ? error.message : t("library.assets.importFailed"));
        } finally {
            if (assetInputRef.current) assetInputRef.current.value = "";
        }
    };

    const changeAssetStatus = async (ids: string[], status: "archived" | "confirmed") => {
        if (!ids.length || batchWorking) return;
        const assetIds = [...ids];
        const archiving = status === "archived";
        let locallyUpdated = false;
        setBatchWorking(true);
        try {
            if (workspaceTeamId) {
                await changeTeamAssetStatusWithSync(assetIds, status);
            } else {
                await ensureAssetsInStore(assetIds);
                for (const id of assetIds) updateAsset(id, { status });
                await flushAssetStorePersistence();
                locallyUpdated = true;
            }
            setSelectedIds((current) => current.filter((id) => !assetIds.includes(id)));
            setArchivingAsset(null);
            setBatchArchiveOpen(false);
            if (locallyUpdated) await saveRemoteUserDataNow([]);
            message.success(t(archiving ? "library.assets.status.archived" : "library.assets.status.restored", { count: assetIds.length }));
        } catch (error) {
            if (locallyUpdated) message.warning(localSavedRemotePendingMessage(t(archiving ? "library.assets.status.archivedLocal" : "library.assets.status.restoredLocal"), error));
            else message.error(error instanceof Error ? error.message : t(archiving ? "library.assets.status.archiveFailed" : "library.assets.status.restoreFailed"));
        } finally {
            void invalidateAssetLibrary();
            setBatchWorking(false);
        }
    };

    const clearDeletedAssetTargets = (deleted: ReadonlySet<string>) => {
        setPreviewAsset((current) => (current && deleted.has(current.id) ? null : current));
        setEditingAsset((current) => (current && deleted.has(current.id) ? null : current));
        setRenamingAsset((current) => (current && deleted.has(current.id) ? null : current));
        setRecommendAsset((current) => (current && deleted.has(current.id) ? null : current));
        setCertifyingAsset((current) => (current && deleted.has(current.id) ? null : current));
        setArchivingAsset((current) => (current && deleted.has(current.id) ? null : current));
    };

    const emptyTrash = async () => {
        if (batchWorking) return;
        setBatchWorking(true);
        let deletedCount = 0;
        const removed = new Set<string>();
        try {
            const ids = await collectAllAssetIds("archived", "delete");
            if (!ids.length) {
                message.info(t("library.assets.trash.alreadyEmpty"));
                return;
            }
            for (let offset = 0; offset < ids.length; offset += pageSize) {
                if (useUserStore.getState().user?.id !== userId) throw new Error(t("library.assets.accountSwitched"));
                const batch = ids.slice(offset, offset + pageSize);
                await deleteAssetsWithRemoteSync(batch);
                batch.forEach((id) => removed.add(id));
                deletedCount += batch.length;
            }
            setSelectedIds([]);
            message.success(t("library.assets.trash.emptied", { count: deletedCount }));
            void invalidateAssetLibrary();
        } catch (error) {
            const reason = error instanceof Error ? error.message : t("library.assets.trash.emptyFailed");
            if (deletedCount) message.warning(t("library.assets.trash.partial", { count: deletedCount, reason }));
            else message.error(reason);
        } finally {
            if (removed.size) clearDeletedAssetTargets(removed);
            setBatchWorking(false);
        }
    };

    const confirmDelete = async () => {
        if (!deletingAsset || batchWorking) return;
        const targetId = deletingAsset.id;
        setBatchWorking(true);
        try {
            if (deletingAsset.pendingLibraryUpload) await cancelPendingLibraryUploads([targetId]);
            else await deleteAssetWithRemoteSync(targetId);
            message.success(t("library.assets.deleted"));
            setSelectedIds((current) => current.filter((id) => id !== targetId));
            clearDeletedAssetTargets(new Set([targetId]));
            setDeletingAsset(null);
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.deleteFailed"));
        } finally {
            setBatchWorking(false);
        }
    };

    const exportSelectedAssets = async () => {
        if (!selectedIds.length || batchWorking) return;
        const ids = [...selectedIds];
        setBatchWorking(true);
        try {
            await exportAssets(await loadAssetsForExport(ids, userId));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("library.assets.exportFailed"));
        } finally {
            setBatchWorking(false);
        }
    };

    const confirmBatchDelete = async () => {
        if (!batchDeletion || batchWorking) return;
        const { local, remote: ids } = batchDeletion;
        setBatchWorking(true);
        const removed = new Set<string>();
        try {
            if (local.length) {
                await cancelPendingLibraryUploads(local);
                local.forEach((id) => removed.add(id));
            }
            if (ids.length && canPurge) {
                if ((useUserStore.getState().user?.id || "") !== userId) throw new Error(t("library.assets.accountSwitched"));
                await deleteAssetsWithRemoteSync(ids);
                ids.forEach((id) => removed.add(id));
            } else if (!local.length) {
                throw new Error("当前无权彻底删除这些素材");
            }
            if (!local.length) message.success(t("library.assets.batchDeleted", { count: removed.size }));
            else message.success(`已清除 ${local.length} 个待同步素材${ids.length ? `，${canPurge ? "已删除" : "已保留"} ${ids.length} 个云端素材` : ""}`);
        } catch (error) {
            const reason = error instanceof Error ? error.message : t("library.assets.batchDeleteFailed");
            if (removed.size) message.warning(`已清除 ${removed.size} 个待同步素材，云端删除失败：${reason}`);
            else message.error(reason);
        } finally {
            if (removed.size) {
                setSelectedIds((current) => current.filter((id) => !removed.has(id)));
                clearDeletedAssetTargets(removed);
                setBatchDeletion(null);
            }
            setBatchWorking(false);
        }
    };

    return (
        <>
            <WorkspacePage grid className="library-page assets-library-page canvas-library-page">
                <div className="studio-band">
                    <header className="collection-navigation-header assets-library-header">
                        <div className="collection-navigation-content">
                            <h1 className={viewMode === "trash" ? "assets-library-context" : "sr-only"}>{viewMode === "trash" ? t("library.assets.page.trashTitle") : t("library.assets.page.title")}</h1>
                            <AssetFilterGroup
                                className="assets-type-filter"
                                title={t("library.assets.page.kindFilter")}
                                options={kindOptions}
                                value={kindFilter}
                                counts={kindCounts}
                                onChange={(value) => {
                                    setKindFilter(value as AssetKind | "all");
                                    setPage(1);
                                }}
                            />
                        </div>
                        <CollectionToolbar
                            trailing={
                                <div className="assets-header-action-buttons">
                                    {viewMode === "trash" ? (
                                        <>
                                            {canPurge && (userId || trashAssets.length > 0) ? (
                                                <Popconfirm
                                                    title={t("library.assets.trash.confirmTitle")}
                                                    description={t("library.assets.trash.confirmDescription")}
                                                    onConfirm={() => void emptyTrash()}
                                                    okText={t("library.assets.trash.confirmOk")}
                                                    okButtonProps={{ danger: true }}
                                                    cancelText={t("common.cancel")}
                                                >
                                                    <Button danger loading={batchWorking} icon={<Trash2 />}>
                                                        {t("library.assets.trash.empty")}
                                                    </Button>
                                                </Popconfirm>
                                            ) : null}
                                            <Button
                                                icon={<RotateCcw />}
                                                onClick={() => {
                                                    resetFilters();
                                                    setViewMode("library");
                                                    setSelectedIds([]);
                                                }}
                                            >
                                                {t("library.assets.page.backToLibrary")}
                                            </Button>
                                        </>
                                    ) : (
                                        <>
                                            <Button
                                                aria-pressed={selectionMode}
                                                onClick={() => {
                                                    setSelecting(!selectionMode);
                                                    setSelectedIds([]);
                                                    selectionAnchor.current = undefined;
                                                }}
                                                disabled={batchWorking}
                                            >
                                                {selectionMode ? t("library.assets.page.exitSelection") : t("library.assets.page.batchSelect")}
                                            </Button>
                                            <Button type="primary" icon={<Plus />} onClick={openCreate}>
                                                {t("library.assets.page.create")}
                                            </Button>
                                            <Button icon={<Images />} onClick={() => setBatchUploadOpen(true)}>
                                                {t("library.assets.page.uploadImages")}
                                            </Button>
                                            <Dropdown
                                                trigger={["click"]}
                                                placement="bottomRight"
                                                menu={{
                                                    items: [
                                                        ...(arkEnabled ? [{ key: "ark", icon: <ShieldCheck />, label: t("library.assets.page.ark"), onClick: () => navigate("/settings?section=ark-assets") }] : []),
                                                        { key: "eagle", icon: <FolderOpen />, label: t("library.assets.page.eagle"), onClick: () => navigate("/plugins/eagle") },
                                                        { key: "package", icon: <FileUp />, label: t("library.assets.page.importPackage"), onClick: () => assetInputRef.current?.click() },
                                                        { key: "model", icon: <Upload />, label: t("library.assets.page.uploadModel"), onClick: () => modelInputRef.current?.click() },
                                                        { key: "export", icon: <Download />, label: t("library.assets.page.exportAll"), onClick: () => void exportAllAssets() },
                                                        { type: "divider" },
                                                        ...(!workspaceTeamId ? [{ key: "storage", icon: <HardDrive />, label: t("library.assets.storage.buy"), onClick: openStoragePurchase }] : []),
                                                        { key: "trash", icon: <Trash2 />, label: t("library.picker.recycleBin"), onClick: openTrash },
                                                    ],
                                                }}
                                            >
                                                <Button type="text" aria-label={t("library.assets.page.moreActions")} aria-haspopup="menu" icon={<MoreHorizontal />} />
                                            </Dropdown>
                                        </>
                                    )}
                                </div>
                            }
                        >
                            <ListSearchInput
                                value={keyword}
                                aria-label={t("library.assets.page.searchPlaceholder")}
                                placeholder={t("library.assets.page.searchPlaceholder")}
                                onValueChange={(value) => {
                                    setPage(1);
                                    setKeyword(value);
                                }}
                            />
                            <AssetFolderFilter
                                folders={folders}
                                counts={folderCounts}
                                value={folderFilter}
                                onChange={(value) => {
                                    setFolderFilter(value);
                                    setPage(1);
                                }}
                                onCreate={() => {
                                    setFolderName("");
                                    setFolderEditor("new");
                                }}
                                onRename={(folder) => {
                                    setFolderName(folder.name);
                                    setFolderEditor(folder);
                                }}
                                onDelete={removeFolder}
                            />
                            <Popover
                                open={filtersOpen}
                                onOpenChange={setFiltersOpen}
                                trigger="click"
                                placement="bottomRight"
                                arrow={false}
                                getPopupContainer={() => document.body}
                                classNames={{ root: "app-product-overlays" }}
                                styles={{ root: { zIndex: "var(--z-popover)" } }}
                                content={
                                    <section
                                        className="assets-filter-popover"
                                        role="dialog"
                                        aria-label={t("account.layout.list.filter")}
                                        onKeyDown={(event) => {
                                            if (event.key !== "Escape") return;
                                            event.stopPropagation();
                                            setFiltersOpen(false);
                                        }}
                                    >
                                        <div className="assets-filter-popover-header">
                                            <strong className="collection-filter-label">{t("account.layout.list.filter")}</strong>
                                            {hasActiveFilters ? (
                                                <Button type="text" size="small" icon={<RotateCcw />} onClick={resetFilters}>
                                                    {t("account.layout.list.reset")}
                                                </Button>
                                            ) : null}
                                        </div>
                                        <div className="assets-filter-popover-field">
                                            <span className="assets-filter-popover-label">{t("library.assets.batch.category")}</span>
                                            <Select
                                                ariaLabel={t("library.assets.batch.category")}
                                                className="w-full"
                                                appearance="soft"
                                                getPopupContainer={(node) => node.parentElement ?? document.body}
                                                value={categoryFilter}
                                                options={categoryOptions.map((option) => ({ ...option, label: option.label + " (" + (categoryCounts.get(option.value) ?? 0) + ")" }))}
                                                onChange={(value) => {
                                                    setCategoryFilter(value as AssetCategory | "all");
                                                    setPage(1);
                                                }}
                                            />
                                        </div>
                                        <div className="assets-filter-popover-field">
                                            <span className="assets-filter-popover-label">{t("library.assets.page.density")}</span>
                                            <Select
                                                ariaLabel={t("library.assets.page.density")}
                                                value={gridDensity}
                                                className="w-full"
                                                appearance="soft"
                                                prefix={<LayoutGrid aria-hidden />}
                                                getPopupContainer={(node) => node.parentElement ?? document.body}
                                                options={assetGridDensityOptions}
                                                onChange={(value) => setGridDensity(parseAssetGridDensity(value))}
                                            />
                                        </div>
                                    </section>
                                }
                            >
                                <Button icon={<SlidersHorizontal />} aria-expanded={filtersOpen} aria-haspopup="dialog">
                                    {t("account.layout.list.filter")}
                                    {categoryFilter !== "all" ? (
                                        <>
                                            <span className="assets-filter-active-dot" aria-hidden />
                                            <span className="sr-only">{t("account.layout.list.filterActive")}</span>
                                        </>
                                    ) : null}
                                </Button>
                            </Popover>
                        </CollectionToolbar>
                    </header>
                </div>

                <div className="collection-content assets-collection-content workspace-pagination-flow">
                    <section className="min-w-0 workspace-pagination-flow">
                        {viewMode === "trash" ? (
                            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-600 dark:text-amber-300">
                                <div className="flex items-center gap-2">
                                    <AlertTriangle className="size-4 shrink-0 text-amber-500" />
                                    <span>{retentionDays > 0 ? t("library.assets.trash.retention", { days: retentionDays }) : t("library.assets.trash.retentionForever")}</span>
                                </div>
                            </div>
                        ) : null}
                        {selectionMode ? (
                            <AssetsBatchBar
                                count={selectedIds.length}
                                isTrash={viewMode === "trash"}
                                allSelected={allFilteredSelected}
                                busy={batchWorking}
                                pageLoading={assetPageQuery.isFetching}
                                onSelectAll={() => selectAssets(Array.from(new Set([...selectedIds, ...visibleAssetIds])))}
                                onClear={() => {
                                    setSelectedIds([]);
                                    selectionAnchor.current = undefined;
                                }}
                                onExport={() => void exportSelectedAssets()}
                                onShareTeam={userId && teamsEnabled && viewMode !== "trash" ? () => setTeamShareIds([...selectedIds]) : undefined}
                                onRestore={canArchiveSelection ? () => void changeAssetStatus(selectedIds, "confirmed") : undefined}
                                onArchive={canArchiveSelection ? () => setBatchArchiveOpen(true) : undefined}
                                localDeleteOnly={!canPurge}
                                onDelete={
                                    !hasPendingEdit && (canPurge || selectedIds.some((id) => pendingIds.has(id)))
                                        ? () => setBatchDeletion({ local: selectedIds.filter((id) => pendingIds.has(id)), remote: selectedIds.filter((id) => !pendingIds.has(id)) })
                                        : undefined
                                }
                            />
                        ) : null}
                        {userId && !visibleAssets.length && assetPageQuery.isPending ? (
                            <WorkspaceLoadingState />
                        ) : userId && !visibleAssets.length && assetPageQuery.isError ? (
                            <WorkspaceErrorState compact onRetry={() => void assetPageQuery.refetch()} />
                        ) : !hasActiveFilters && validAssets.length === 0 && totalAssets === 0 ? (
                            viewMode === "trash" ? (
                                <WorkspaceState icon="assets" compact title={t("library.picker.recycleBinEmpty")} />
                            ) : (
                                <AssetsEmptyState onNew={openCreate} onImport={() => assetInputRef.current?.click()} onGoCanvas={() => navigate(workspacePath("/canvas"))} />
                            )
                        ) : (
                            <>
                                {visibleAssets.length === 0 ? (
                                    <WorkspaceNoResultsState icon="assets" compact query={keyword} onClear={resetFilters} />
                                ) : (
                                    <CollectionGrid className="library-grid assets-library-grid" style={{ "--collection-grid-min-width": `${assetGridCardMinWidth[gridDensity]}px` } as React.CSSProperties}>
                                        {visibleAssets.map((asset) => (
                                            <AssetCard
                                                key={asset.id}
                                                asset={asset}
                                                selected={selectedIds.includes(asset.id)}
                                                selectionMode={selectionMode}
                                                isTrash={viewMode === "trash"}
                                                retentionDays={retentionDays}
                                                onSelect={(selected, range) => selectAsset(asset.id, selected, range)}
                                                onOpen={() => setPreviewAsset(asset)}
                                                onEdit={() => void openEdit(asset)}
                                                onRename={asset.pendingLibraryUpload ? undefined : () => setRenamingAsset(asset)}
                                                onCopy={copyAssetText}
                                                onDownload={downloadImage}
                                                onRestore={canArchive(asset.id) ? () => void changeAssetStatus([asset.id], "confirmed") : undefined}
                                                onArchive={canArchive(asset.id) ? () => setArchivingAsset(asset) : undefined}
                                                onDelete={!asset.pendingLibraryBaseUpdatedAt && (canPurge || asset.pendingLibraryUpload) ? () => setDeletingAsset(asset) : undefined}
                                                onRetryUpload={asset.pendingLibraryUpload ? () => void retryUpload(asset.id) : undefined}
                                                syncing={batchWorking}
                                                folderOptions={folderSelectOptions}
                                                onMoveToFolder={(folderId) => void moveAssetToFolder(asset, folderId)}
                                                onRecommend={
                                                    workspaceTeamId || !userId
                                                        ? undefined
                                                        : (candidate) => {
                                                              setRecommendAsset(candidate);
                                                              setRecommendNote("");
                                                              setRecommendConsent(false);
                                                          }
                                                }
                                                arkProgress={arkEnabled ? arkProgress.get(asset.id) : undefined}
                                            />
                                        ))}
                                    </CollectionGrid>
                                )}
                                <PaginationBar
                                    current={page}
                                    pageSize={pageSize}
                                    total={totalAssets}
                                    pageSizeOptions={[40, 80, 120]}
                                    onChange={(nextPage, nextPageSize) => {
                                        setPage(nextPageSize !== pageSize ? 1 : nextPage);
                                        setPageSize(nextPageSize);
                                    }}
                                />
                            </>
                        )}
                    </section>
                </div>
            </WorkspacePage>

            <ArkCertifyModal asset={certifyingAsset} onClose={() => setCertifyingAsset(null)} />
            {renamingAsset ? (
                <AssetRenameModal
                    key={renamingAsset.id}
                    asset={renamingAsset}
                    onClose={() => setRenamingAsset(null)}
                    onSaved={async (id, title) => {
                        setPreviewAsset((current) => (current?.id === id ? { ...current, title } : current));
                        await invalidateAssetLibrary();
                    }}
                />
            ) : null}
            <AppModal
                className="workspace-modal workspace-modal-wide library-modal library-asset-editor"
                title={editingAsset ? t("library.assets.form.editTitle") : t("library.assets.page.create")}
                open={isAssetOpen}
                onCancel={() => {
                    if (assetSaving) return;
                    draftFileRead?.abort();
                    setDraftFileRead(null);
                    setIsAssetOpen(false);
                }}
                onOk={() => form.submit()}
                okText={imageUploading ? t("library.assets.form.uploading") : t("common.save")}
                cancelText={t("common.cancel")}
                confirmLoading={assetSaving}
                okButtonProps={{ disabled: Boolean(draftFileRead) }}
                cancelButtonProps={{ disabled: assetSaving }}
                closable={!assetSaving}
                destroyOnHidden
                centered
            >
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
                    <Form form={form} disabled={assetSaving || Boolean(draftFileRead)} layout="vertical" initialValues={{ kind: "text", category: "other", tags: [] }} onFinish={saveAsset} scrollToFirstError={{ block: "center", focus: true }}>
                        <Form.Item name="kind" label={t("library.assets.form.kind")}>
                            <Select
                                appearance="field"
                                options={[
                                    { label: t("library.assets.kind.text"), value: "text" },
                                    { label: t("library.assets.kind.image"), value: "image" },
                                ]}
                                onChange={(value) => setFormKind(value)}
                            />
                        </Form.Item>
                        <Form.Item name="category" label={t("library.assets.batch.category")} extra={editingAsset?.category === ARK_ASSET_CATEGORY ? t("library.assets.form.arkCategoryLocked") : undefined}>
                            <Select appearance="field" disabled={editingAsset?.category === ARK_ASSET_CATEGORY} options={editingAsset?.category === ARK_ASSET_CATEGORY ? arkLockedCategoryOptions : ASSET_ASSIGNABLE_CATEGORY_OPTIONS} />
                        </Form.Item>
                        <Form.Item name="title" label={t("library.assets.form.title")} rules={[{ required: true, whitespace: true, message: t("library.assets.form.titleRequired") }]}>
                            <Input placeholder={t("library.assets.form.titlePlaceholder")} />
                        </Form.Item>
                        {formKind === "image" && (
                            <Form.Item
                                name="image"
                                label={t("library.assets.form.image")}
                                rules={[{ required: true, message: t("library.assets.form.imageRequired") }]}
                                getValueProps={(value?: AssetFormValues["image"]) => ({ title: value?.file?.name })}
                                extra={
                                    imageDraft ? (
                                        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                                            {imageFile ? (
                                                <>
                                                    <span className="min-w-0 truncate">{imageFile.name}</span>
                                                    <Tag color="gold">{t("library.assets.form.pendingUpload")}</Tag>
                                                </>
                                            ) : (
                                                <span title={resourceStorageTitle(imageDraft.storageKey)}>{resourceStorageLabel(imageDraft.storageKey)}</span>
                                            )}
                                            <span>
                                                {imageDraft.width}×{imageDraft.height} · {formatBytes(imageDraft.bytes)}
                                            </span>
                                        </div>
                                    ) : (
                                        t("library.assets.form.noImage")
                                    )
                                }
                            >
                                <Button icon={<Upload className="size-4" />} onClick={() => imageInputRef.current?.click()}>
                                    {imageUploading ? t("library.assets.form.imageUploading") : t("library.assets.form.chooseImage")}
                                </Button>
                            </Form.Item>
                        )}
                        <Form.Item label={t("library.assets.form.coverUrl")} htmlFor="coverUrl">
                            <Space.Compact className="w-full">
                                <Form.Item name="coverUrl" noStyle getValueProps={(value?: string) => ({ value: value?.startsWith("data:") ? "" : value })}>
                                    <Input allowClear placeholder={coverUrl.startsWith("data:") ? t("library.assets.form.coverSelected") : t("library.assets.form.coverUrlPlaceholder")} />
                                </Form.Item>
                                {coverUrl.startsWith("data:") && <Button onClick={() => form.setFieldValue("coverUrl", "")}>{t("library.assets.batch.remove")}</Button>}
                                <Button icon={<Upload className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                    {t("library.assets.form.upload")}
                                </Button>
                            </Space.Compact>
                        </Form.Item>
                        <Form.Item name="tags" label={t("library.assets.form.tags")}>
                            <Select appearance="field" mode="tags" tokenSeparators={[",", "，"]} placeholder={t("library.assets.form.tagsPlaceholder")} />
                        </Form.Item>
                        <Form.Item
                            name="arkAssetId"
                            label={t("library.assets.form.arkAssetId")}
                            extra={editingAsset?.arkCertification ? t("library.ark.detail.hint") : undefined}
                            rules={[{ pattern: /^asset-[A-Za-z0-9-]+$/, message: t("library.assets.form.arkAssetIdInvalid") }]}
                        >
                            <Input autoComplete="off" allowClear disabled={Boolean(editingAsset?.arkCertification)} placeholder={t("library.assets.form.arkAssetIdPlaceholder")} />
                        </Form.Item>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Form.Item name="source" label={t("library.assets.form.source")}>
                                <Input placeholder={t("library.assets.form.sourcePlaceholder")} />
                            </Form.Item>
                            <Form.Item name="note" label={t("library.assets.form.note")}>
                                <Input placeholder={t("library.assets.form.optional")} />
                            </Form.Item>
                        </div>
                        {formKind === "text" && (
                            <Form.Item name="content" label={t("library.assets.form.content")} rules={[{ required: true, whitespace: true, message: t("library.assets.form.contentRequired") }]}>
                                <Input.TextArea rows={8} placeholder={t("library.assets.form.contentPlaceholder")} />
                            </Form.Item>
                        )}
                    </Form>
                    <div className="lg:pl-4">
                        <Typography.Text strong className="text-xs">
                            {coverUrl ? t("library.assets.form.coverPreview") : formKind === "image" ? t("library.assets.form.image") : t("library.assets.form.preview")}
                        </Typography.Text>
                        <div className="mt-2 overflow-hidden rounded-md bg-stone-100 dark:bg-stone-900">
                            {previewUrl ? (
                                <div className={`asset-preview-uploading ${imageUploading ? "is-uploading" : ""}`}>
                                    <img src={previewUrl} alt="" loading="lazy" decoding="async" className="aspect-[4/3] w-full object-cover" />
                                    {imageUploading && imageUploadProgress ? (
                                        <div className="asset-preview-uploading-panel">
                                            <div className="asset-preview-uploading-copy">
                                                <span>{imageUploadProgress.phase === "confirming" ? t("library.assets.form.confirming") : t("library.assets.form.uploadingCloud")}</span>
                                                {typeof imageUploadProgress.percent === "number" ? <strong>{imageUploadProgress.percent}%</strong> : null}
                                            </div>
                                            <Progress percent={imageUploadProgress.percent} showInfo={false} size="small" status="active" />
                                        </div>
                                    ) : null}
                                </div>
                            ) : (
                                <div className="flex aspect-[4/3] items-center justify-center bg-stone-100 p-5 text-center text-sm text-stone-500 dark:bg-stone-900">
                                    {formKind === "image" ? t("library.assets.form.noImage") : content || t("library.assets.form.noCover")}
                                </div>
                            )}
                            <div className="bg-background p-3">
                                <Typography.Text strong ellipsis className="block">
                                    {title || t("library.picker.untitled")}
                                </Typography.Text>
                                <div className="mt-2 flex flex-wrap gap-2">
                                    {tags.length ? (
                                        tags.map((tag) => (
                                            <Tag key={tag} className="m-0">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <Tag className="m-0">{t("library.assets.form.noTags")}</Tag>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readDraftFile("cover", event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readDraftFile("image", event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
            </AppModal>

            <AssetPreviewModal
                asset={previewAsset}
                onClose={() => setPreviewAsset(null)}
                onCopy={copyAssetText}
                onDownload={downloadImage}
                ark={
                    arkEnabled && previewAsset
                        ? {
                              progress: arkProgress.get(previewAsset.id),
                              onCertify: (asset) => setCertifyingAsset(asset),
                              onManage: () => navigate("/settings?section=ark-assets"),
                          }
                        : undefined
                }
            />

            <AppModal
                className="library-modal library-confirm-modal"
                title="推荐为官方素材"
                width={480}
                open={Boolean(recommendAsset)}
                onCancel={() => {
                    if (!recommendSaving) setRecommendAsset(null);
                }}
                confirmLoading={recommendSaving}
                cancelText="取消"
                footer={(_, { CancelBtn }) => (
                    <div className="flex items-center justify-end gap-2">
                        <CancelBtn />
                        <SubmitButton label="提交审核" loading={recommendSaving} onClick={() => void submitRecommendation()} />
                    </div>
                )}
                centered
            >
                <Space direction="vertical" className="w-full">
                    <Typography.Text>推荐「{recommendAsset?.title}」后，原个人素材仍保留；管理员审核通过后，官方库会直接引用同一份资源，不会为每个用户复制文件。</Typography.Text>
                    <Checkbox checked={recommendConsent} onChange={(event) => setRecommendConsent(event.target.checked)}>
                        我确认有权授权出彩及其用户使用此素材（包括商业用途）；版权仍归原权利人所有。
                    </Checkbox>
                    <Input.TextArea value={recommendNote} maxLength={2000} showCount rows={4} placeholder="可补充素材用途、来源或合规说明（选填）" onChange={(event) => setRecommendNote(event.target.value)} />
                </Space>
            </AppModal>

            <AssetBatchUploadModal
                open={batchUploadOpen}
                defaultFolderId={activeFolderId ?? ""}
                folders={folders}
                onClose={() => setBatchUploadOpen(false)}
                onComplete={async () => {
                    setBatchUploadOpen(false);
                    setPage(1);
                    await invalidateAssetLibrary();
                }}
            />

            <AppModal
                className="library-modal library-confirm-modal"
                title={folderEditor === "new" ? t("library.assets.folder.create") : t("library.assets.folder.rename")}
                width={440}
                open={Boolean(folderEditor)}
                confirmLoading={folderSaving}
                onCancel={() => {
                    if (!folderSaving) setFolderEditor(null);
                }}
                onOk={() => void saveFolder()}
                okText={t("common.save")}
                cancelText={t("common.cancel")}
                centered
            >
                <Input autoFocus value={folderName} maxLength={40} placeholder={t("library.assets.folder.namePlaceholder")} onChange={(event) => setFolderName(event.target.value)} onPressEnter={() => void saveFolder()} />
            </AppModal>

            <input ref={assetInputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importAssetZip(event.target.files?.[0])} />
            <input
                ref={modelInputRef}
                type="file"
                accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
                className="hidden"
                onChange={(event) => {
                    void readModelFile(event.target.files?.[0]);
                    event.currentTarget.value = "";
                }}
            />

            <AppModal
                className="library-modal library-confirm-modal"
                title={t("library.assets.archive.title")}
                width={440}
                open={Boolean(archivingAsset)}
                onCancel={() => {
                    if (!batchWorking) setArchivingAsset(null);
                }}
                onOk={() => {
                    if (archivingAsset) {
                        void changeAssetStatus([archivingAsset.id], "archived");
                    }
                }}
                confirmLoading={batchWorking}
                cancelButtonProps={{ disabled: batchWorking }}
                okText={t("library.assets.archive.ok")}
                cancelText={t("common.cancel")}
                centered
            >
                <p className="m-0 text-[var(--fs-ui)] text-muted-foreground">{t("library.assets.archive.confirm", { name: archivingAsset?.title })}</p>
            </AppModal>
            <AppModal
                className="library-modal library-confirm-modal"
                title={t("library.assets.archive.batchTitle")}
                width={440}
                open={batchArchiveOpen}
                onCancel={() => {
                    if (!batchWorking) setBatchArchiveOpen(false);
                }}
                onOk={() => void changeAssetStatus(selectedIds, "archived")}
                confirmLoading={batchWorking}
                cancelButtonProps={{ disabled: batchWorking }}
                okText={t("library.assets.archive.ok")}
                cancelText={t("common.cancel")}
                centered
            >
                <p className="m-0 text-[var(--fs-ui)] text-muted-foreground">{t("library.assets.archive.batchConfirm", { count: selectedIds.length })}</p>
            </AppModal>
            <AppModal
                className="library-modal library-confirm-modal"
                title={t("library.assets.delete.title")}
                width={440}
                open={Boolean(deletingAsset)}
                onCancel={() => {
                    if (!batchWorking) setDeletingAsset(null);
                }}
                onOk={() => void confirmDelete()}
                confirmLoading={batchWorking}
                cancelButtonProps={{ disabled: batchWorking }}
                okText={t("library.picker.deletePermanently")}
                okButtonProps={{ danger: true }}
                cancelText={t("common.cancel")}
                centered
            >
                <p className="m-0 text-[var(--fs-ui)] text-muted-foreground">{deletingAsset?.pendingLibraryUpload ? `取消上传并彻底删除本机素材「${deletingAsset.title}」？` : t("library.assets.delete.confirm", { name: deletingAsset?.title })}</p>
            </AppModal>
            <AppModal
                className="library-modal library-confirm-modal"
                title={t("library.assets.delete.batchTitle")}
                width={440}
                open={Boolean(batchDeletion)}
                onCancel={() => {
                    if (!batchWorking) setBatchDeletion(null);
                }}
                onOk={() => void confirmBatchDelete()}
                confirmLoading={batchWorking}
                cancelButtonProps={{ disabled: batchWorking }}
                okText={t("library.picker.deletePermanently")}
                okButtonProps={{ danger: true }}
                cancelText={t("common.cancel")}
                centered
            >
                <p className="m-0 text-[var(--fs-ui)] text-muted-foreground">
                    {batchDeletion?.local.length
                        ? `取消上传并彻底删除 ${batchDeletion.local.length} 个本机素材${batchDeletion.remote.length ? `，${canPurge ? "同时彻底删除" : "保留"} ${batchDeletion.remote.length} 个云端素材` : ""}？`
                        : t("library.assets.delete.batchConfirm", { count: batchDeletion?.remote.length })}
                </p>
            </AppModal>
            {teamsEnabled && teamShareIds ? <TeamAssetShareModal key={userId} assetIds={teamShareIds} onClose={() => setTeamShareIds(null)} /> : null}
        </>
    );
}
