import { createElement, type ComponentType, type SVGProps } from "react";
import {
    IconActivity,
    IconAddressBook,
    IconAdjustmentsHorizontal,
    IconAlertCircle,
    IconAlertTriangle,
    IconAlignCenter,
    IconAlignLeft,
    IconAlignLeftJustified,
    IconAlignRight,
    IconAperture,
    IconAppWindow,
    IconApps,
    IconArchive,
    IconArchiveOff,
    IconArrowBackUp,
    IconArrowBarToDown,
    IconArrowBarToUp,
    IconArrowDown,
    IconArrowDownLeft,
    IconArrowForwardUp,
    IconArrowLeft,
    IconArrowNarrowRight,
    IconArrowRight,
    IconArrowUp,
    IconArrowUpRight,
    IconArrowsLeftRight,
    IconArrowsMaximize,
    IconArrowsMinimize,
    IconArrowsRightLeft,
    IconArrowsShuffle,
    IconAspectRatio,
    IconAt,
    IconBadgeCc,
    IconBan,
    IconBell,
    IconBellOff,
    IconBellRinging,
    IconBlocks,
    IconBold,
    IconBolt,
    IconBone,
    IconBook,
    IconBook2,
    IconBookmark,
    IconBookmarkPlus,
    IconBooks,
    IconBox,
    IconBraces,
    IconBrain,
    IconBrandAlipay,
    IconBrandQq,
    IconBrandWechat,
    IconBroadcast,
    IconBrush,
    IconBug,
    IconBuilding,
    IconBuildingBank,
    IconBuildingStore,
    IconBulb,
    IconCalendarMonth,
    IconCamera,
    IconCarrot,
    IconCat,
    IconCategory2,
    IconChartArrowsVertical,
    IconChartBar,
    IconChartLine,
    IconCheck,
    IconChecklist,
    IconChecks,
    IconChevronDown,
    IconChevronLeft,
    IconChevronRight,
    IconChevronUp,
    IconChevronsDown,
    IconChevronsLeft,
    IconChevronsRight,
    IconCircle,
    IconCircleCheck,
    IconCircleDot,
    IconCircleOff,
    IconCirclePause,
    IconCirclePlay,
    IconCircleX,
    IconClick,
    IconClipboard,
    IconClipboardCheck,
    IconClipboardCopy,
    IconClock,
    IconClockCancel,
    IconClockHour3,
    IconCloud,
    IconCloudCheck,
    IconCloudDownload,
    IconCloudFog,
    IconCloudOff,
    IconCloudRain,
    IconCloudStorm,
    IconCloudUpload,
    IconCode,
    IconCoin,
    IconCoins,
    IconColumns2,
    IconColumns3,
    IconCommand,
    IconCompass,
    IconContrast,
    IconCopy,
    IconCopyPlus,
    IconCopyright,
    IconCornerDownRight,
    IconCornerUpLeft,
    IconCpu,
    IconCpu2,
    IconCreditCard,
    IconCrop,
    IconCrosshair,
    IconCrown,
    IconCube,
    IconCurrentLocation,
    IconDatabase,
    IconDeviceDesktop,
    IconDeviceDesktopCog,
    IconDeviceFloppy,
    IconDiamond,
    IconDice5,
    IconDimensions,
    IconDots,
    IconDownload,
    IconEdit,
    IconEraser,
    IconExternalLink,
    IconEye,
    IconEyeOff,
    IconFaceId,
    IconFile,
    IconFile3d,
    IconFileAlert,
    IconFileCode,
    IconFileCode2,
    IconFileDownload,
    IconFileImport,
    IconFileMusic,
    IconFilePlus,
    IconFileTime,
    IconFileTypePng,
    IconFileUpload,
    IconFileZip,
    IconFilter,
    IconFlag,
    IconFlame,
    IconFlask,
    IconFocusCentered,
    IconFolder,
    IconFolderOpen,
    IconFolderPlus,
    IconFolderSymlink,
    IconFolders,
    IconFrame,
    IconGauge,
    IconGift,
    IconGitBranch,
    IconGizmo,
    IconGridDots,
    IconGripHorizontal,
    IconGripVertical,
    IconHandStop,
    IconHash,
    IconHeart,
    IconHelpCircle,
    IconHierarchy2,
    IconHighlight,
    IconHistory,
    IconHome,
    IconId,
    IconInbox,
    IconInfinity,
    IconInfoCircle,
    IconItalic,
    IconJson,
    IconKey,
    IconKeyboard,
    IconLamp,
    IconLanguage,
    IconLassoPolygon,
    IconLayoutAlignBottom,
    IconLayoutAlignCenter,
    IconLayoutAlignLeft,
    IconLayoutAlignMiddle,
    IconLayoutAlignRight,
    IconLayoutAlignTop,
    IconLayoutBoard,
    IconLayoutBottombar,
    IconLayoutDashboard,
    IconLayoutDistributeHorizontal,
    IconLayoutDistributeVertical,
    IconLayoutGrid,
    IconLayoutList,
    IconLayoutNavbar,
    IconLayoutRows,
    IconLayoutSidebar,
    IconLayoutSidebarLeftCollapse,
    IconLayoutSidebarLeftExpand,
    IconLayoutSidebarRight,
    IconLayoutSidebarRightCollapse,
    IconLayoutSidebarRightExpand,
    IconLibraryPhoto,
    IconLink,
    IconList,
    IconListCheck,
    IconListDetails,
    IconListNumbers,
    IconLoader2,
    IconLocationOff,
    IconLock,
    IconLockOpen,
    IconLogin2,
    IconLogout,
    IconMagnet,
    IconMail,
    IconMailCheck,
    IconMailQuestion,
    IconMailSearch,
    IconMan,
    IconMap,
    IconMapPin,
    IconMapPinCheck,
    IconMarquee,
    IconMarquee2,
    IconMaximize,
    IconMenu2,
    IconMessage,
    IconMessage2,
    IconMessageCircle,
    IconMessagePlus,
    IconMicrophone,
    IconMicrophoneOff,
    IconMinus,
    IconMoodPlus,
    IconMoodSmile,
    IconMoon,
    IconMountain,
    IconMovie,
    IconNotes,
    IconPackage,
    IconPackageExport,
    IconPackages,
    IconPaint,
    IconPalette,
    IconPaperclip,
    IconPencil,
    IconPencilMinus,
    IconPhotoOff,
    IconPhotoPlus,
    IconPhotoScan,
    IconPhotoUp,
    IconPhotoVideo,
    IconPictureInPicture,
    IconPin,
    IconPlanet,
    IconPlayerPause,
    IconPlayerPlay,
    IconPlayerSkipBack,
    IconPlayerSkipForward,
    IconPlayerStop,
    IconPlayerTrackNext,
    IconPlayerTrackPrev,
    IconPlaylistAdd,
    IconPlug,
    IconPlugConnected,
    IconPlus,
    IconPointer2,
    IconPower,
    IconPuzzle,
    IconQuote,
    IconReceipt,
    IconRefresh,
    IconResize,
    IconRobot,
    IconRocket,
    IconRosetteDiscountCheck,
    IconRotate2,
    IconRotate3d,
    IconRotateClockwise2,
    IconRoute,
    IconScan,
    IconScanEye,
    IconSchema,
    IconScissors,
    IconScreenShare,
    IconScript,
    IconSearch,
    IconSelector,
    IconSend,
    IconServer,
    IconServer2,
    IconServerCog,
    IconSettings,
    IconShare,
    IconShieldCheck,
    IconShieldExclamation,
    IconShieldX,
    IconShirt,
    IconShoe,
    IconShoppingBag,
    IconSitemapPlus,
    IconSnowflake,
    IconSortAscendingLetters,
    IconSparkles,
    IconSpeakerphone,
    IconSquare,
    IconSquareCheck,
    IconSquarePlus,
    IconStack,
    IconStack2,
    IconStar,
    IconStopwatch,
    IconStrikethrough,
    IconSubtask,
    IconSun,
    IconSunWind,
    IconTable,
    IconTags,
    IconTarget,
    IconTemplate,
    IconTextScan2,
    IconTextSize,
    IconTicket,
    IconToggleLeft,
    IconTool,
    IconTrash,
    IconTrees,
    IconUnderline,
    IconUnlink,
    IconUpload,
    IconUser,
    IconUserCheck,
    IconUserCircle,
    IconUserCog,
    IconUserPlus,
    IconUsers,
    IconVolume,
    IconVolumeOff,
    IconWallet,
    IconWand,
    IconWaveSine,
    IconWaveform,
    IconWifi,
    IconWorld,
    IconX,
    IconZoomCancel,
    IconZoomIn,
    IconZoomOut,
    IconZoomScan,
    type TablerIcon,
} from "@tabler/icons-react";

export type IconProps = SVGProps<SVGSVGElement> & {
    size?: number | string;
};

export type IconComponent = ComponentType<IconProps>;

const DEFAULT_STROKE = 1.6;

function tablerIcon(Component: TablerIcon, options?: { name?: string; active?: boolean }): IconComponent {
    function WrappedTablerIcon({ size = 24, width, height, strokeWidth, stroke, color, children, ...props }: IconProps) {
        const hidden = !(props["aria-label"] || props["aria-labelledby"] || children);
        return createElement(
            Component,
            {
                ...props,
                size,
                ...(width !== undefined ? { width } : undefined),
                ...(height !== undefined ? { height } : undefined),
                color: stroke ?? color,
                stroke: strokeWidth ?? DEFAULT_STROKE,
                "aria-hidden": props["aria-hidden"] ?? (hidden || undefined),
                role: props.role ?? (hidden ? undefined : "img"),
                focusable: props.focusable ?? "false",
                ...(options?.name ? { "data-icon": options.name } : undefined),
                ...(options?.active !== undefined ? { "data-icon-active": options.active } : undefined),
            },
            children,
        );
    }
    WrappedTablerIcon.displayName = Component.displayName || Component.name;
    return WrappedTablerIcon;
}

export const Braces = /* @__PURE__ */ tablerIcon(IconBraces);
export const BrainCircuit = /* @__PURE__ */ tablerIcon(IconBrain);
export const BrandAlipay = /* @__PURE__ */ tablerIcon(IconBrandAlipay);
export const BrandMark = /* @__PURE__ */ tablerIcon(IconInfinity);
export const BrandQq = /* @__PURE__ */ tablerIcon(IconBrandQq);
export const BrandWechat = /* @__PURE__ */ tablerIcon(IconBrandWechat);
export const Activity = /* @__PURE__ */ tablerIcon(IconActivity);
export const AlertCircle = /* @__PURE__ */ tablerIcon(IconAlertCircle);
export const AlertTriangle = /* @__PURE__ */ tablerIcon(IconAlertTriangle, { name: "alert-triangle" });
export const AlignCenter = /* @__PURE__ */ tablerIcon(IconAlignCenter);
export const AlignHorizontalJustifyCenter = /* @__PURE__ */ tablerIcon(IconLayoutAlignCenter);
export const AlignHorizontalJustifyEnd = /* @__PURE__ */ tablerIcon(IconLayoutAlignRight);
export const AlignHorizontalJustifyStart = /* @__PURE__ */ tablerIcon(IconLayoutAlignLeft);
export const AlignHorizontalSpaceAround = /* @__PURE__ */ tablerIcon(IconLayoutDistributeHorizontal);
export const AlignHorizontalSpaceBetween = /* @__PURE__ */ tablerIcon(IconLayoutDistributeHorizontal);
export const AlignJustify = /* @__PURE__ */ tablerIcon(IconAlignLeftJustified);
export const AlignLeft = /* @__PURE__ */ tablerIcon(IconAlignLeft);
export const AlignRight = /* @__PURE__ */ tablerIcon(IconAlignRight);
export const AlignVerticalJustifyCenter = /* @__PURE__ */ tablerIcon(IconLayoutAlignMiddle);
export const AlignVerticalJustifyEnd = /* @__PURE__ */ tablerIcon(IconLayoutAlignBottom);
export const AlignVerticalJustifyStart = /* @__PURE__ */ tablerIcon(IconLayoutAlignTop);
export const AlignVerticalSpaceAround = /* @__PURE__ */ tablerIcon(IconLayoutDistributeVertical);
export const AlignVerticalSpaceBetween = /* @__PURE__ */ tablerIcon(IconLayoutDistributeVertical);
export const Aperture = /* @__PURE__ */ tablerIcon(IconAperture);
export const AppWindow = /* @__PURE__ */ tablerIcon(IconAppWindow);
export const Apps = /* @__PURE__ */ tablerIcon(IconApps);
export const Archive = /* @__PURE__ */ tablerIcon(IconArchive);
export const ArchiveRestore = /* @__PURE__ */ tablerIcon(IconArchive);
export const ArchiveX = /* @__PURE__ */ tablerIcon(IconArchiveOff);
export const ArrowDown = /* @__PURE__ */ tablerIcon(IconArrowDown);
export const ArrowDownAZ = /* @__PURE__ */ tablerIcon(IconSortAscendingLetters);
export const ArrowDownLeft = /* @__PURE__ */ tablerIcon(IconArrowDownLeft);
export const ArrowDownToLine = /* @__PURE__ */ tablerIcon(IconArrowBarToDown);
export const ArrowLeft = /* @__PURE__ */ tablerIcon(IconArrowLeft);
export const ArrowLeftRight = /* @__PURE__ */ tablerIcon(IconArrowsLeftRight);
export const ArrowRight = /* @__PURE__ */ tablerIcon(IconArrowRight);
export const ArrowRightLeft = /* @__PURE__ */ tablerIcon(IconArrowsRightLeft);
export const ArrowUp = /* @__PURE__ */ tablerIcon(IconArrowUp);
export const ArrowUpRight = /* @__PURE__ */ tablerIcon(IconArrowUpRight);
export const ArrowUpToLine = /* @__PURE__ */ tablerIcon(IconArrowBarToUp);
export const AtSign = /* @__PURE__ */ tablerIcon(IconAt);
export const AudioLines = /* @__PURE__ */ tablerIcon(IconWaveform);
export const BadgeCheck = /* @__PURE__ */ tablerIcon(IconRosetteDiscountCheck);
export const Ban = /* @__PURE__ */ tablerIcon(IconBan);
export const BarChart3 = /* @__PURE__ */ tablerIcon(IconChartBar);
export const Bell = /* @__PURE__ */ tablerIcon(IconBell);
export const BellOff = /* @__PURE__ */ tablerIcon(IconBellOff);
export const BellRing = /* @__PURE__ */ tablerIcon(IconBellRinging);
export const Blocks = /* @__PURE__ */ tablerIcon(IconBlocks);
export const Bold = /* @__PURE__ */ tablerIcon(IconBold);
export const Bone = /* @__PURE__ */ tablerIcon(IconBone);
export const BookMarked = /* @__PURE__ */ tablerIcon(IconBook2);
export const BookOpen = /* @__PURE__ */ tablerIcon(IconBook);
export const BookOpenCheck = /* @__PURE__ */ tablerIcon(IconBook);
export const BookOpenText = /* @__PURE__ */ tablerIcon(IconBook);
export const Bookmark = /* @__PURE__ */ tablerIcon(IconBookmark);
export const BookmarkPlus = /* @__PURE__ */ tablerIcon(IconBookmarkPlus);
export const Bot = /* @__PURE__ */ tablerIcon(IconRobot, { name: "bot" });
export const Box = /* @__PURE__ */ tablerIcon(IconBox);
export const BoxSelect = /* @__PURE__ */ tablerIcon(IconMarquee);
export const Boxes = /* @__PURE__ */ tablerIcon(IconPackages);
export const Brush = /* @__PURE__ */ tablerIcon(IconBrush);
export const Bug = /* @__PURE__ */ tablerIcon(IconBug);
export const Building2 = /* @__PURE__ */ tablerIcon(IconBuilding);
export const Cable = /* @__PURE__ */ tablerIcon(IconPlugConnected);
export const CalendarDays = /* @__PURE__ */ tablerIcon(IconCalendarMonth);
export const Camera = /* @__PURE__ */ tablerIcon(IconCamera, { name: "camera" });
export const Captions = /* @__PURE__ */ tablerIcon(IconBadgeCc);
export const Cat = /* @__PURE__ */ tablerIcon(IconCat, { name: "cat" });
export const ChartGantt = /* @__PURE__ */ tablerIcon(IconChartArrowsVertical);
export const ChartNoAxesCombined = /* @__PURE__ */ tablerIcon(IconChartLine);
export const Check = /* @__PURE__ */ tablerIcon(IconCheck);
export const CheckCheck = /* @__PURE__ */ tablerIcon(IconChecks);
export const CheckCircle2 = /* @__PURE__ */ tablerIcon(IconCircleCheck);
export const CheckSquare2 = /* @__PURE__ */ tablerIcon(IconSquareCheck);
export const ChevronDown = /* @__PURE__ */ tablerIcon(IconChevronDown, { name: "chevron-down" });
export const ChevronLeft = /* @__PURE__ */ tablerIcon(IconChevronLeft);
export const ChevronRight = /* @__PURE__ */ tablerIcon(IconChevronRight);
export const ChevronUp = /* @__PURE__ */ tablerIcon(IconChevronUp);
export const ChevronsDownUp = /* @__PURE__ */ tablerIcon(IconChevronsDown);
export const ChevronsLeft = /* @__PURE__ */ tablerIcon(IconChevronsLeft);
export const ChevronsRight = /* @__PURE__ */ tablerIcon(IconChevronsRight);
export const ChevronsUpDown = /* @__PURE__ */ tablerIcon(IconSelector);
export const Circle = /* @__PURE__ */ tablerIcon(IconCircle);
export const CircleAlert = /* @__PURE__ */ tablerIcon(IconAlertCircle);
export const CircleCheckBig = /* @__PURE__ */ tablerIcon(IconCircleCheck);
export const CircleDollarSign = /* @__PURE__ */ tablerIcon(IconCoin);
export const CircleDot = /* @__PURE__ */ tablerIcon(IconCircleDot);
export const CircleHelp = /* @__PURE__ */ tablerIcon(IconHelpCircle);
export const CirclePlay = /* @__PURE__ */ tablerIcon(IconCirclePlay, { name: "play-pause-circle" });
export const CircleSlash = /* @__PURE__ */ tablerIcon(IconCircleOff);
export const CircleStop = /* @__PURE__ */ tablerIcon(IconPlayerStop);
export const CircleUserRound = /* @__PURE__ */ tablerIcon(IconUserCircle, { name: "user" });
export const Clapperboard = /* @__PURE__ */ tablerIcon(IconMovie, { name: "film" });
export const Clipboard = /* @__PURE__ */ tablerIcon(IconClipboard);
export const ClipboardCheck = /* @__PURE__ */ tablerIcon(IconClipboardCheck);
export const ClipboardPaste = /* @__PURE__ */ tablerIcon(IconClipboardCopy);
export const Clock = /* @__PURE__ */ tablerIcon(IconClock);
export const Clock3 = /* @__PURE__ */ tablerIcon(IconClockHour3);
export const Cloud = /* @__PURE__ */ tablerIcon(IconCloud);
export const CloudCheck = /* @__PURE__ */ tablerIcon(IconCloudCheck);
export const CloudDownload = /* @__PURE__ */ tablerIcon(IconCloudDownload);
export const CloudFog = /* @__PURE__ */ tablerIcon(IconCloudFog);
export const CloudLightning = /* @__PURE__ */ tablerIcon(IconCloudStorm);
export const CloudOff = /* @__PURE__ */ tablerIcon(IconCloudOff);
export const CloudRain = /* @__PURE__ */ tablerIcon(IconCloudRain);
export const CloudSun = /* @__PURE__ */ tablerIcon(IconSunWind);
export const CloudUpload = /* @__PURE__ */ tablerIcon(IconCloudUpload);
export const Code2 = /* @__PURE__ */ tablerIcon(IconCode);
export const Coins = /* @__PURE__ */ tablerIcon(IconCoins);
export const Columns2 = /* @__PURE__ */ tablerIcon(IconColumns2);
export const Columns3 = /* @__PURE__ */ tablerIcon(IconColumns3);
export const Command = /* @__PURE__ */ tablerIcon(IconCommand);
export const Compass = /* @__PURE__ */ tablerIcon(IconCompass);
export const ContactRound = /* @__PURE__ */ tablerIcon(IconAddressBook);
export const Contrast = /* @__PURE__ */ tablerIcon(IconContrast);
export const Copy = /* @__PURE__ */ tablerIcon(IconCopy);
export const CopyPlus = /* @__PURE__ */ tablerIcon(IconCopyPlus);
export const Copyright = /* @__PURE__ */ tablerIcon(IconCopyright);
export const CornerDownRight = /* @__PURE__ */ tablerIcon(IconCornerDownRight);
export const CornerUpLeft = /* @__PURE__ */ tablerIcon(IconCornerUpLeft);
export const Cpu = /* @__PURE__ */ tablerIcon(IconCpu);
export const CreditCard = /* @__PURE__ */ tablerIcon(IconCreditCard);
export const Crop = /* @__PURE__ */ tablerIcon(IconCrop);
export const Crosshair = /* @__PURE__ */ tablerIcon(IconCrosshair);
export const Crown = /* @__PURE__ */ tablerIcon(IconCrown);
export const Cuboid = /* @__PURE__ */ tablerIcon(IconCube);
export const Database = /* @__PURE__ */ tablerIcon(IconDatabase);
export const Dice5 = /* @__PURE__ */ tablerIcon(IconDice5);
export const Download = /* @__PURE__ */ tablerIcon(IconDownload);
export const Edit3 = /* @__PURE__ */ tablerIcon(IconEdit);
export const Ellipsis = /* @__PURE__ */ tablerIcon(IconDots);
export const Eraser = /* @__PURE__ */ tablerIcon(IconEraser);
export const Expand = /* @__PURE__ */ tablerIcon(IconArrowsMaximize);
export const ExternalLink = /* @__PURE__ */ tablerIcon(IconExternalLink);
export const Eye = /* @__PURE__ */ tablerIcon(IconEye, { name: "visibility", active: false });
export const EyeOff = /* @__PURE__ */ tablerIcon(IconEyeOff, { name: "visibility", active: true });
export const FastForward = /* @__PURE__ */ tablerIcon(IconPlayerTrackNext);
export const File = /* @__PURE__ */ tablerIcon(IconFile);
export const FileArchive = /* @__PURE__ */ tablerIcon(IconFileZip);
export const FileAudio = /* @__PURE__ */ tablerIcon(IconFileMusic);
export const FileBox = /* @__PURE__ */ tablerIcon(IconFile3d);
export const FileBraces = /* @__PURE__ */ tablerIcon(IconFileCode);
export const FileClock = /* @__PURE__ */ tablerIcon(IconFileTime);
export const FileCode2 = /* @__PURE__ */ tablerIcon(IconFileCode2);
export const FileDown = /* @__PURE__ */ tablerIcon(IconFileDownload);
export const FileImage = /* @__PURE__ */ tablerIcon(IconFileTypePng);
export const FileJson = /* @__PURE__ */ tablerIcon(IconJson);
export const FilePlus = /* @__PURE__ */ tablerIcon(IconFilePlus);
export const FileText = /* @__PURE__ */ tablerIcon(IconNotes);
export const FileUp = /* @__PURE__ */ tablerIcon(IconFileUpload);
export const FileVideo = /* @__PURE__ */ tablerIcon(IconMovie);
export const FileWarning = /* @__PURE__ */ tablerIcon(IconFileAlert);
export const Film = /* @__PURE__ */ tablerIcon(IconMovie, { name: "film" });
export const Filter = /* @__PURE__ */ tablerIcon(IconFilter);
export const Flag = /* @__PURE__ */ tablerIcon(IconFlag);
export const Flame = /* @__PURE__ */ tablerIcon(IconFlame);
export const FlameFilled: IconComponent = function FlameFilled({ size = 24, width = size, height = size, color = "currentColor", className, ...props }: IconProps) {
    const hidden = !(props["aria-label"] || props["aria-labelledby"]);
    return createElement(
        "svg",
        {
            xmlns: "http://www.w3.org/2000/svg",
            width,
            height,
            viewBox: "0 0 24 24",
            fill: "none",
            color,
            className,
            "aria-hidden": props["aria-hidden"] ?? (hidden || undefined),
            role: props.role ?? (hidden ? undefined : "img"),
            focusable: props.focusable ?? "false",
            ...props,
        },
        createElement("path", {
            d: "M13.2 1.8C14.4 7 7.5 8.4 9 13.2C6.5 12.8 5.6 10.9 5.5 9C.4 14.5 3.5 22 11.8 22C19.8 22 23.2 13.3 18.5 7.8C18.8 11.3 17.2 12.3 15.9 12.5C17.8 7.7 14.9 3 13.2 1.8Z M12.4 12.6C12.6 15.3 9.5 15.5 9.5 18.1C9.5 20.4 14.8 21.5 15.1 17.8C15.2 15.9 13.5 13.8 12.4 12.6Z",
            fill: "currentColor",
            fillRule: "evenodd",
        }),
    );
};
export const FlaskConical = /* @__PURE__ */ tablerIcon(IconFlask);
export const Focus = /* @__PURE__ */ tablerIcon(IconFocusCentered);
export const FoldVertical = /* @__PURE__ */ tablerIcon(IconArrowsMinimize);
export const Folder = /* @__PURE__ */ tablerIcon(IconFolder);
export const FolderInput = /* @__PURE__ */ tablerIcon(IconFolderSymlink);
export const FolderKanban = /* @__PURE__ */ tablerIcon(IconFolder);
export const FolderOpen = /* @__PURE__ */ tablerIcon(IconFolderOpen);
export const FolderPlus = /* @__PURE__ */ tablerIcon(IconFolderPlus);
export const FolderTree = /* @__PURE__ */ tablerIcon(IconFolders);
export const Footprints = /* @__PURE__ */ tablerIcon(IconShoe);
export const Frame = /* @__PURE__ */ tablerIcon(IconFrame);
export const Gauge = /* @__PURE__ */ tablerIcon(IconGauge);
export const Gem = /* @__PURE__ */ tablerIcon(IconDiamond);
export const Gift = /* @__PURE__ */ tablerIcon(IconGift);
export const GitBranch = /* @__PURE__ */ tablerIcon(IconGitBranch);
export const Globe = /* @__PURE__ */ tablerIcon(IconWorld);
export const Globe2 = /* @__PURE__ */ tablerIcon(IconWorld);
export const Grid2X2 = /* @__PURE__ */ tablerIcon(IconLayoutGrid);
export const Grid2x2 = /* @__PURE__ */ tablerIcon(IconLayoutGrid);
export const Grid3X3 = /* @__PURE__ */ tablerIcon(IconGridDots);
export const Grid3x3 = /* @__PURE__ */ tablerIcon(IconGridDots);
export const Grip = /* @__PURE__ */ tablerIcon(IconGripHorizontal);
export const GripVertical = /* @__PURE__ */ tablerIcon(IconGripVertical);
export const Hand = /* @__PURE__ */ tablerIcon(IconHandStop);
export const HardDrive = /* @__PURE__ */ tablerIcon(IconServer2);
export const HardDriveUpload = /* @__PURE__ */ tablerIcon(IconCloudUpload);
export const Hash = /* @__PURE__ */ tablerIcon(IconHash);
export const Heart = /* @__PURE__ */ tablerIcon(IconHeart);
export const HelpCircle = /* @__PURE__ */ tablerIcon(IconHelpCircle);
export const Highlighter = /* @__PURE__ */ tablerIcon(IconHighlight);
export const History = /* @__PURE__ */ tablerIcon(IconHistory);
export const Home = /* @__PURE__ */ tablerIcon(IconHome);
export const IdCard = /* @__PURE__ */ tablerIcon(IconId);
export const Image = /* @__PURE__ */ tablerIcon(IconLibraryPhoto);
export const ImageIcon = /* @__PURE__ */ tablerIcon(IconLibraryPhoto);
export const ImageOff = /* @__PURE__ */ tablerIcon(IconPhotoOff);
export const ImagePlus = /* @__PURE__ */ tablerIcon(IconPhotoPlus);
export const ImageUp = /* @__PURE__ */ tablerIcon(IconPhotoUp);
export const ImageUpscale = /* @__PURE__ */ tablerIcon(IconPhotoScan);
export const Images = /* @__PURE__ */ tablerIcon(IconPhotoVideo);
export const Import = /* @__PURE__ */ tablerIcon(IconFileImport);
export const Inbox = /* @__PURE__ */ tablerIcon(IconInbox);
export const Infinity = /* @__PURE__ */ tablerIcon(IconInfinity);
export const Info = /* @__PURE__ */ tablerIcon(IconInfoCircle);
export const Italic = /* @__PURE__ */ tablerIcon(IconItalic);
export const KeyRound = /* @__PURE__ */ tablerIcon(IconKey);
export const Keyboard = /* @__PURE__ */ tablerIcon(IconKeyboard);
export const LampDesk = /* @__PURE__ */ tablerIcon(IconLamp);
export const Landmark = /* @__PURE__ */ tablerIcon(IconBuildingBank);
export const Languages = /* @__PURE__ */ tablerIcon(IconLanguage);
export const Layers = /* @__PURE__ */ tablerIcon(IconStack2, { name: "layers" });
export const Layers2 = /* @__PURE__ */ tablerIcon(IconStack, { name: "layers" });
export const Layers3 = /* @__PURE__ */ tablerIcon(IconStack2, { name: "layers" });
export const LayoutGrid = /* @__PURE__ */ tablerIcon(IconLayoutGrid);
export const LayoutList = /* @__PURE__ */ tablerIcon(IconLayoutList);
export const LayoutTemplate = /* @__PURE__ */ tablerIcon(IconTemplate);
export const Library = /* @__PURE__ */ tablerIcon(IconBooks);
export const LibraryBig = /* @__PURE__ */ tablerIcon(IconBooks);
export const Lightbulb = /* @__PURE__ */ tablerIcon(IconBulb);
export const Link2 = /* @__PURE__ */ tablerIcon(IconLink);
export const List = /* @__PURE__ */ tablerIcon(IconList);
export const ListChecks = /* @__PURE__ */ tablerIcon(IconChecklist);
export const ListDetails = /* @__PURE__ */ tablerIcon(IconListDetails);
export const ListFilter = /* @__PURE__ */ tablerIcon(IconFilter);
export const ListOrdered = /* @__PURE__ */ tablerIcon(IconListNumbers);
export const ListPlus = /* @__PURE__ */ tablerIcon(IconPlaylistAdd);
export const ListTodo = /* @__PURE__ */ tablerIcon(IconListCheck);
export const ListTree = /* @__PURE__ */ tablerIcon(IconSubtask);
export const Loader2 = /* @__PURE__ */ tablerIcon(IconLoader2);
export const LoaderCircle = /* @__PURE__ */ tablerIcon(IconLoader2);
export const LocateFixed = /* @__PURE__ */ tablerIcon(IconCurrentLocation);
export const LocateOff = /* @__PURE__ */ tablerIcon(IconLocationOff);
export const Lock = /* @__PURE__ */ tablerIcon(IconLock, { name: "lock" });
export const LockKeyhole = /* @__PURE__ */ tablerIcon(IconLock, { name: "lock" });
export const LockOpen = /* @__PURE__ */ tablerIcon(IconLockOpen);
export const LogIn = /* @__PURE__ */ tablerIcon(IconLogin2);
export const LogOut = /* @__PURE__ */ tablerIcon(IconLogout);
export const Magnet = /* @__PURE__ */ tablerIcon(IconMagnet);
export const Mail = /* @__PURE__ */ tablerIcon(IconMail);
export const MailCheck = /* @__PURE__ */ tablerIcon(IconMailCheck);
export const MailQuestion = /* @__PURE__ */ tablerIcon(IconMailQuestion);
export const MailSearch = /* @__PURE__ */ tablerIcon(IconMailSearch);
export const Map = /* @__PURE__ */ tablerIcon(IconMap);
export const MapPin = /* @__PURE__ */ tablerIcon(IconMapPin);
export const MapPinned = /* @__PURE__ */ tablerIcon(IconMapPinCheck);
export const Maximize = /* @__PURE__ */ tablerIcon(IconMaximize);
export const Maximize2 = /* @__PURE__ */ tablerIcon(IconArrowsMaximize);
export const Megaphone = /* @__PURE__ */ tablerIcon(IconSpeakerphone);
export const MemoryStick = /* @__PURE__ */ tablerIcon(IconCpu2);
export const Menu = /* @__PURE__ */ tablerIcon(IconMenu2);
export const MessageCircle = /* @__PURE__ */ tablerIcon(IconMessageCircle);
export const MessageSquare = /* @__PURE__ */ tablerIcon(IconMessage);
export const MessageSquarePlus = /* @__PURE__ */ tablerIcon(IconMessagePlus);
export const MessageSquareText = /* @__PURE__ */ tablerIcon(IconMessage2);
export const Mic = /* @__PURE__ */ tablerIcon(IconMicrophone);
export const MicOff = /* @__PURE__ */ tablerIcon(IconMicrophoneOff);
export const Minimize2 = /* @__PURE__ */ tablerIcon(IconArrowsMinimize);
export const Minus = /* @__PURE__ */ tablerIcon(IconMinus);
export const Monitor = /* @__PURE__ */ tablerIcon(IconDeviceDesktop);
export const MonitorCog = /* @__PURE__ */ tablerIcon(IconDeviceDesktopCog);
export const MonitorPlay = /* @__PURE__ */ tablerIcon(IconPlayerPlay);
export const MonitorUp = /* @__PURE__ */ tablerIcon(IconScreenShare);
export const Moon = /* @__PURE__ */ tablerIcon(IconMoon);
export const MoreHorizontal = /* @__PURE__ */ tablerIcon(IconDots);
export const Mountain = /* @__PURE__ */ tablerIcon(IconMountain);
export const MousePointer2 = /* @__PURE__ */ tablerIcon(IconPointer2);
export const MousePointerClick = /* @__PURE__ */ tablerIcon(IconClick);
export const Move3D = /* @__PURE__ */ tablerIcon(IconGizmo);
export const Move3d = /* @__PURE__ */ tablerIcon(IconGizmo);
export const MoveRight = /* @__PURE__ */ tablerIcon(IconArrowNarrowRight);
export const Music2 = /* @__PURE__ */ tablerIcon(IconWaveform);
export const Network = /* @__PURE__ */ tablerIcon(IconHierarchy2);
export const Notes = /* @__PURE__ */ tablerIcon(IconNotes);
export const Orbit = /* @__PURE__ */ tablerIcon(IconPlanet);
export const Package = /* @__PURE__ */ tablerIcon(IconPackage);
export const PackageCheck = /* @__PURE__ */ tablerIcon(IconPackageExport);
export const Paintbrush = /* @__PURE__ */ tablerIcon(IconPaint);
export const Paintbrush2 = /* @__PURE__ */ tablerIcon(IconBrush);
export const Palette = /* @__PURE__ */ tablerIcon(IconPalette);
export const PanelBottom = /* @__PURE__ */ tablerIcon(IconLayoutBottombar);
export const PanelLeft = /* @__PURE__ */ tablerIcon(IconLayoutSidebar);
export const PanelLeftClose = /* @__PURE__ */ tablerIcon(IconLayoutSidebarLeftCollapse);
export const PanelLeftOpen = /* @__PURE__ */ tablerIcon(IconLayoutSidebarLeftExpand);
export const PanelRight = /* @__PURE__ */ tablerIcon(IconLayoutSidebarRight);
export const PanelRightClose = /* @__PURE__ */ tablerIcon(IconLayoutSidebarRightCollapse);
export const PanelRightOpen = /* @__PURE__ */ tablerIcon(IconLayoutSidebarRightExpand);
export const PanelTop = /* @__PURE__ */ tablerIcon(IconLayoutNavbar);
export const PanelsLeftBottom = /* @__PURE__ */ tablerIcon(IconLayoutBoard);
export const PanelsTopLeft = /* @__PURE__ */ tablerIcon(IconLayoutDashboard);
export const Paperclip = /* @__PURE__ */ tablerIcon(IconPaperclip);
export const Pause = /* @__PURE__ */ tablerIcon(IconPlayerPause);
export const PauseCircle = /* @__PURE__ */ tablerIcon(IconCirclePause);
export const PenLine = /* @__PURE__ */ tablerIcon(IconPencil);
export const Pencil = /* @__PURE__ */ tablerIcon(IconPencil);
export const PencilLine = /* @__PURE__ */ tablerIcon(IconPencilMinus);
export const PersonStanding = /* @__PURE__ */ tablerIcon(IconMan);
export const PictureInPicture2 = /* @__PURE__ */ tablerIcon(IconPictureInPicture);
export const Pin = /* @__PURE__ */ tablerIcon(IconPin);
export const Play = /* @__PURE__ */ tablerIcon(IconPlayerPlay);
export const Plug = /* @__PURE__ */ tablerIcon(IconPlug);
export const PlugZap = /* @__PURE__ */ tablerIcon(IconPlugConnected);
export const Plus = /* @__PURE__ */ tablerIcon(IconPlus);
export const Power = /* @__PURE__ */ tablerIcon(IconPower);
export const PowerOff = /* @__PURE__ */ tablerIcon(IconPower);
export const Puzzle = /* @__PURE__ */ tablerIcon(IconPuzzle);
export const Quote = /* @__PURE__ */ tablerIcon(IconQuote);
export const Rabbit = /* @__PURE__ */ tablerIcon(IconCarrot, { name: "rabbit" });
export const RadioTower = /* @__PURE__ */ tablerIcon(IconBroadcast);
export const Ratio = /* @__PURE__ */ tablerIcon(IconAspectRatio);
export const ReceiptText = /* @__PURE__ */ tablerIcon(IconReceipt);
export const Redo2 = /* @__PURE__ */ tablerIcon(IconArrowForwardUp);
export const RefreshCw = /* @__PURE__ */ tablerIcon(IconRefresh);
export const Rewind = /* @__PURE__ */ tablerIcon(IconPlayerTrackPrev);
export const Rocket = /* @__PURE__ */ tablerIcon(IconRocket, { name: "rocket" });
export const Rotate3D = /* @__PURE__ */ tablerIcon(IconRotate3d);
export const Rotate3d = /* @__PURE__ */ tablerIcon(IconRotate3d);
export const RotateCcw = /* @__PURE__ */ tablerIcon(IconRotate2);
export const RotateCw = /* @__PURE__ */ tablerIcon(IconRotateClockwise2);
export const Route = /* @__PURE__ */ tablerIcon(IconRoute);
export const Rows3 = /* @__PURE__ */ tablerIcon(IconLayoutRows);
export const Save = /* @__PURE__ */ tablerIcon(IconDeviceFloppy);
export const Scale3d = /* @__PURE__ */ tablerIcon(IconDimensions);
export const Scaling = /* @__PURE__ */ tablerIcon(IconResize);
export const Scan = /* @__PURE__ */ tablerIcon(IconScan);
export const ScanEye = /* @__PURE__ */ tablerIcon(IconScanEye);
export const ScanFace = /* @__PURE__ */ tablerIcon(IconFaceId);
export const ScanSearch = /* @__PURE__ */ tablerIcon(IconZoomScan);
export const ScanText = /* @__PURE__ */ tablerIcon(IconTextScan2);
export const Scissors = /* @__PURE__ */ tablerIcon(IconScissors);
export const ScrollText = /* @__PURE__ */ tablerIcon(IconScript);
export const Search = /* @__PURE__ */ tablerIcon(IconSearch);
export const SearchX = /* @__PURE__ */ tablerIcon(IconZoomCancel);
export const Send = /* @__PURE__ */ tablerIcon(IconSend);
export const Server = /* @__PURE__ */ tablerIcon(IconServer);
export const ServerCog = /* @__PURE__ */ tablerIcon(IconServerCog);
export const Settings = /* @__PURE__ */ tablerIcon(IconSettings);
export const Settings2 = /* @__PURE__ */ tablerIcon(IconAdjustmentsHorizontal);
export const Shapes = /* @__PURE__ */ tablerIcon(IconCategory2);
export const Share2 = /* @__PURE__ */ tablerIcon(IconShare);
export const ShieldAlert = /* @__PURE__ */ tablerIcon(IconShieldExclamation, { name: "shield" });
export const ShieldCheck = /* @__PURE__ */ tablerIcon(IconShieldCheck, { name: "shield" });
export const ShieldX = /* @__PURE__ */ tablerIcon(IconShieldX, { name: "shield" });
export const Shirt = /* @__PURE__ */ tablerIcon(IconShirt);
export const ShoppingBag = /* @__PURE__ */ tablerIcon(IconShoppingBag);
export const Shuffle = /* @__PURE__ */ tablerIcon(IconArrowsShuffle);
export const SitemapPlus = /* @__PURE__ */ tablerIcon(IconSitemapPlus);
export const SkipBack = /* @__PURE__ */ tablerIcon(IconPlayerSkipBack);
export const SkipForward = /* @__PURE__ */ tablerIcon(IconPlayerSkipForward);
export const SlidersHorizontal = /* @__PURE__ */ tablerIcon(IconAdjustmentsHorizontal);
export const Smile = /* @__PURE__ */ tablerIcon(IconMoodSmile);
export const SmilePlus = /* @__PURE__ */ tablerIcon(IconMoodPlus);
export const Snowflake = /* @__PURE__ */ tablerIcon(IconSnowflake);
export const Sparkles = /* @__PURE__ */ tablerIcon(IconSparkles, { name: "star" });
export const Square = /* @__PURE__ */ tablerIcon(IconSquare);
export const SquareArrowOutUpRight = /* @__PURE__ */ tablerIcon(IconExternalLink);
export const SquareDashed = /* @__PURE__ */ tablerIcon(IconMarquee2);
export const SquareDashedMousePointer = /* @__PURE__ */ tablerIcon(IconLassoPolygon);
export const SquarePen = /* @__PURE__ */ tablerIcon(IconEdit);
export const SquarePlus = /* @__PURE__ */ tablerIcon(IconSquarePlus);
export const Star = /* @__PURE__ */ tablerIcon(IconStar, { name: "star" });
export const Store = /* @__PURE__ */ tablerIcon(IconBuildingStore);
export const Strikethrough = /* @__PURE__ */ tablerIcon(IconStrikethrough);
export const Sun = /* @__PURE__ */ tablerIcon(IconSun);
export const Table2 = /* @__PURE__ */ tablerIcon(IconTable);
export const Tags = /* @__PURE__ */ tablerIcon(IconTags);
export const Target = /* @__PURE__ */ tablerIcon(IconTarget);
export const TicketCheck = /* @__PURE__ */ tablerIcon(IconTicket);
export const Timer = /* @__PURE__ */ tablerIcon(IconStopwatch);
export const TimerReset = /* @__PURE__ */ tablerIcon(IconClockCancel);
export const ToggleLeft = /* @__PURE__ */ tablerIcon(IconToggleLeft);
export const Trash2 = /* @__PURE__ */ tablerIcon(IconTrash);
export const Trees = /* @__PURE__ */ tablerIcon(IconTrees);
export const TriangleAlert = /* @__PURE__ */ tablerIcon(IconAlertTriangle, { name: "alert-triangle" });
export const Type = /* @__PURE__ */ tablerIcon(IconTextSize);
export const Underline = /* @__PURE__ */ tablerIcon(IconUnderline);
export const Undo2 = /* @__PURE__ */ tablerIcon(IconArrowBackUp);
export const Unlink = /* @__PURE__ */ tablerIcon(IconUnlink);
export const Unlock = /* @__PURE__ */ tablerIcon(IconLockOpen);
export const Upload = /* @__PURE__ */ tablerIcon(IconUpload);
export const UploadCloud = /* @__PURE__ */ tablerIcon(IconCloudUpload);
export const UserPlus = /* @__PURE__ */ tablerIcon(IconUserPlus);
export const UserRound = /* @__PURE__ */ tablerIcon(IconUser, { name: "user" });
export const UserRoundCheck = /* @__PURE__ */ tablerIcon(IconUserCheck);
export const UserRoundCog = /* @__PURE__ */ tablerIcon(IconUserCog);
export const UserRoundPlus = /* @__PURE__ */ tablerIcon(IconUserPlus);
export const Users = /* @__PURE__ */ tablerIcon(IconUsers);
export const UsersRound = /* @__PURE__ */ tablerIcon(IconUsers);
export const Video = /* @__PURE__ */ tablerIcon(IconCirclePlay, { name: "video" });
export const Volume2 = /* @__PURE__ */ tablerIcon(IconVolume);
export const VolumeX = /* @__PURE__ */ tablerIcon(IconVolumeOff);
export const Wallet = /* @__PURE__ */ tablerIcon(IconWallet);
export const WalletCards = /* @__PURE__ */ tablerIcon(IconWallet);
export const Wand2 = /* @__PURE__ */ tablerIcon(IconWand);
export const Waves = /* @__PURE__ */ tablerIcon(IconWaveSine);
export const Wifi = /* @__PURE__ */ tablerIcon(IconWifi);
export const Workflow = /* @__PURE__ */ tablerIcon(IconSchema);
export const Wrench = /* @__PURE__ */ tablerIcon(IconTool);
export const X = /* @__PURE__ */ tablerIcon(IconX);
export const XCircle = /* @__PURE__ */ tablerIcon(IconCircleX);
export const Zap = /* @__PURE__ */ tablerIcon(IconBolt);
export const ZoomIn = /* @__PURE__ */ tablerIcon(IconZoomIn);
export const ZoomOut = /* @__PURE__ */ tablerIcon(IconZoomOut);
