import { create } from "zustand";
import type { GuestCatalogModel } from "@/services/api/logical-models";

// 游客目录仅供浏览；登录后的执行配置仍由 config store 管理。
export const useModelCatalogStore = create<{ status: "idle" | "loading" | "ready" | "error"; guestModels: GuestCatalogModel[]; guestChoice?: GuestCatalogModel }>(() => ({ status: "idle", guestModels: [] }));
