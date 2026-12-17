import { GM_getValue, GM_setValue } from '$';

export type Actor = { id: string; name: string };
export type ActorPreset = { name: string; actors: Actor[] };
export type Place = { id: string; name: string; prefecture: string; address: string };
export type ImageData = { dataUrl: string; name: string; type: string };

export type FormSnapshot = {
  fields: Record<string, string>;
  selects: Record<string, string>;
  actors: Actor[];
  prefecture: string;
  place: { id: string; name: string } | null;
};

// 登录后自动上传图片的任务（createdAt 兼作标识）
export type UploadJob = {
  image: ImageData;
  eventName: string;
  placeId: string;
  date?: string; // "2026/12/9"（不补零）
  createdAt: number;
  candidates?: string[]; // 可能是新活动的 ID（还没核对）
  eventId?: string; // 核对过的新活动 ID
  siteImageAt?: number | null; // 上传前 S3 图片的时间（null：没有图片；undefined：还没等过）
  sends?: number; // 已经发送的次数
};

// Tampermonkey 存储里的全部键（只存在用户浏览器里）
type Store = {
  actorPresets: ActorPreset[];
  recentPlaces: Place[];
  recentActors: Actor[];
  formSnapshot: FormSnapshot | null;
  draftImage: ImageData | null;
  uploadJobs: UploadJob[];
  pendingUpload: UploadJob | null; // 0.6.0 以前的任务（只有一个），读到就移进 uploadJobs
  formDraft: (FormSnapshot & { savedAt: number }) | null;
  editDrafts: Record<string, FormSnapshot & { savedAt: number; base: string }>; // 活动 ID → 编辑页草稿（base：打开时的原值）
  imageVersions: Record<string, number>; // 活动 ID → 图片更新时间（用来绕过浏览器缓存）
};

export const load = <K extends keyof Store>(key: K, fallback: Store[K]): Store[K] =>
  GM_getValue(key, fallback);

export const save = <K extends keyof Store>(key: K, value: Store[K]) => GM_setValue(key, value);
