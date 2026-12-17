import { describe, expect, it } from 'vitest';
import { activeJobs, addCandidates, addJob, isSameEvent } from '../src/features/uploadJobs';
import type { UploadJob } from '../src/lib/storage';

const MIN = 60 * 1000;
const job = (createdAt: number, more: Partial<UploadJob> = {}): UploadJob => ({
  image: { dataUrl: '', name: 'a.png', type: 'image/png' }, eventName: 'ライブ', placeId: '1', date: '2026/12/9', createdAt, ...more,
});

describe('activeJobs', () => {
  it('找到活动的保留 24 小时，没找到的 30 分钟', () => {
    const jobs = [job(0), job(1, { eventId: '10' })];
    expect(activeJobs(jobs, 29 * MIN)).toHaveLength(2);
    expect(activeJobs(jobs, 31 * MIN)).toEqual([jobs[1]]);
    expect(activeJobs(jobs, 25 * 60 * MIN)).toEqual([]);
  });
});

describe('addJob', () => {
  it('同一内容再次提交时代替还没找到活动的任务，其他的保留', () => {
    const others = [job(1, { eventId: '10' }), job(2, { date: '2026/12/10' })];
    expect(addJob([...others, job(3)], job(4))).toEqual([...others, job(4)]);
  });
});

describe('addCandidates', () => {
  it('完成页只给最后的任务，并排除其他任务的活动', () => {
    const jobs = [job(1, { eventId: '10' }), job(2), job(3)];
    expect(addCandidates(jobs, ['10', '11'], true).map((j) => j.candidates)).toEqual([undefined, undefined, ['11']]);
  });
  it('活动页给所有还没找到活动的任务，保留已有的候选', () => {
    const jobs = [job(1), job(2, { candidates: ['11'] })];
    expect(addCandidates(jobs, ['12'], false).map((j) => j.candidates)).toEqual([['12'], ['12', '11']]);
  });
  it('没有任务时', () => expect(addCandidates([], ['1'], true)).toEqual([]));
});

describe('isSameEvent', () => {
  const event = { eventName: 'ライブ ', placeId: '1', date: '2026/12/9' };
  it('活动名、会场、日期都一致', () => {
    expect(isSameEvent(job(0), event)).toBe(true);
    expect(isSameEvent(job(0), { ...event, eventName: '別' })).toBe(false);
    expect(isSameEvent(job(0), { ...event, placeId: '2' })).toBe(false);
    expect(isSameEvent(job(0), { ...event, date: '2026/12/10' })).toBe(false);
  });
  it('没有或读不出来的项目不比较', () => {
    expect(isSameEvent(job(0, { date: undefined }), { ...event, placeId: '' })).toBe(true);
    expect(isSameEvent(job(0), { ...event, date: '' })).toBe(true);
  });
});
