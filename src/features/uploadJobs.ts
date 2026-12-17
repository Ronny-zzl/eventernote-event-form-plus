import type { UploadJob } from '../lib/storage';

// 登录后自动上传图片的任务列表（纯函数）

// 找到新活动后保留 24 小时；还没找到时只保留 30 分钟（按活动名找，时间太长可能碰上别的同名活动）
const FOUND_TTL_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_TTL_MS = 30 * 60 * 1000;
const MAX_CANDIDATES = 5;

export const activeJobs = (jobs: UploadJob[], now: number) =>
  jobs.filter((job) => now - job.createdAt < (job.eventId ? FOUND_TTL_MS : UNKNOWN_TTL_MS));

// 同一内容再次提交（登录失败后重试等）时，代替之前那个还没找到活动的任务
export const addJob = (jobs: UploadJob[], job: UploadJob) => [
  ...jobs.filter((j) => j.eventId || j.eventName !== job.eventName || j.placeId !== job.placeId || j.date !== job.date),
  job,
];

// 给还没找到活动的任务记下候选 ID。完成页对应的是最后提交的那个任务；
// 活动页可能是其中任何一个的。已经属于其他任务的活动除外（昼夜公演等同名活动连续登录时）
export const addCandidates = (jobs: UploadJob[], ids: string[], latestOnly: boolean) => {
  const taken = new Set(jobs.map((job) => job.eventId));
  const free = ids.filter((id) => !taken.has(id));
  const latest = Math.max(...jobs.map((job) => job.createdAt));
  if (!free.length) return jobs;
  return jobs.map((job) => job.eventId || (latestOnly && job.createdAt !== latest)
    ? job
    : { ...job, candidates: [...new Set([...free, ...(job.candidates ?? [])])].slice(0, MAX_CANDIDATES) });
};

type EventValues = { eventName: string; placeId: string; date: string };

// 候选的活动是不是这个任务登录的。读不出来（空）的项目不比较；会场读不出来时由上传前的检查中止
export const isSameEvent = (job: UploadJob, event: EventValues) =>
  event.eventName.trim() === job.eventName.trim()
  && (!job.placeId || !event.placeId || event.placeId === job.placeId)
  && (!job.date || !event.date || event.date === job.date);
