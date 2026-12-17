import { dataUrlToBlob, S3_EVENT_IMAGE } from '../lib/image';
import { showNotice } from '../lib/notice';
import { findInitialPlace, parseHtml, sleep } from '../lib/page';
import { load, save, type ImageData, type UploadJob } from '../lib/storage';
import { markImageUpdated, refreshEventImages } from './imageCache';
import { activeJobs, addCandidates, addJob, isSameEvent } from './uploadJobs';

// 登录完成后：找到新活动，等网站自动生成图片后，用编辑页原样提交并附上图片。
// 页面跳转时脚本会中断，所以每一步的进度都存进任务，由之后打开的页面接着做

const readJobs = () => {
  const old = load('pendingUpload', null);
  if (old) save('pendingUpload', null);
  const jobs = load('uploadJobs', []);
  const active = activeJobs(old ? [...jobs, old] : jobs, Date.now());
  if (old || active.length !== jobs.length) save('uploadJobs', active);
  return active;
};

const getJob = (createdAt: number) => readJobs().find((job) => job.createdAt === createdAt);

// 任务可能已被其他页面删除，这时不会重新加回去
const updateJob = (job: UploadJob, patch: Partial<UploadJob>) => {
  save('uploadJobs', readJobs().map((j) => (j.createdAt === job.createdAt ? { ...j, ...patch } : j)));
  return { ...job, ...patch };
};

export const dropUpload = (job?: UploadJob) => {
  if (job) save('uploadJobs', readJobs().filter((j) => j.createdAt !== job.createdAt));
};

// 确认页的隐藏字段里日期的形式没有确认过，所以从登录页提交时的快照里取
export const queueUpload = (job: Pick<UploadJob, 'image' | 'eventName' | 'placeId'>) => {
  const snapshot = load('formSnapshot', null);
  const { date_year, date_month, date_day } = snapshot?.selects ?? {};
  const sameForm = snapshot?.fields.event_name?.trim() === job.eventName.trim();
  const date = sameForm && date_year && date_month && date_day ? [date_year, date_month, date_day].map(Number).join('/') : undefined;
  save('uploadJobs', addJob(readJobs(), { ...job, date, createdAt: Date.now() }));
};

// 从编辑页的表单读出核对用的内容（当前页面或 fetch 来的文档）
const readEvent = (form: HTMLFormElement, doc: Document) => {
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? '';
  const date = ['date_year', 'date_month', 'date_day'].map((id) => Number((doc.getElementById(id) as HTMLSelectElement | null)?.value));
  return {
    form,
    eventName: value('event_name'),
    // 会场下拉框由页面脚本 searchPlaces(都道府県, 会场ID) 填充，HTML 里是空的
    placeId: findInitialPlace(doc)?.id ?? '',
    date: date.every(Boolean) ? date.join('/') : '',
    hasLink: !!value('link').trim(),
  };
};

// 编辑页打开的活动有没有还没上传的图片
export const findUpload = (eventId: string, form: HTMLFormElement) => {
  const jobs = readJobs();
  const found = jobs.find((job) => job.eventId === eventId);
  if (found) return found;
  const event = readEvent(form, document);
  const candidate = jobs.find((job) => !job.eventId && job.candidates?.includes(eventId) && isSameEvent(job, event));
  return candidate && updateJob(candidate, { eventId, candidates: undefined });
};

const EVENT_LINK = /^(?:https?:\/\/www\.eventernote\.com)?\/events\/(\d+)\/?$/;
const isCompletePage = () => location.pathname.startsWith('/events/add/complete');

// 新活动的 ID 候选。活动页看 URL；完成页找活动链接：电脑版在 .page 里，手机版的结构不同，
// 所以不看结构，先取文字里带活动名的链接，再按页面顺序取其他的。后面会核对内容，多试几个也安全
const candidateEventIds = (eventName: string) => {
  const m = location.pathname.match(/^\/events\/(\d+)\/?$/);
  if (m) return [m[1]];
  if (!isCompletePage()) return [];
  const links = [...document.querySelectorAll('a[href]')]
    .map((a) => ({ text: a.textContent ?? '', id: a.getAttribute('href')!.match(EVENT_LINK)?.[1] }))
    .filter((link): link is { text: string; id: string } => !!link.id);
  return [...new Set([...links.filter((link) => link.text.includes(eventName.trim())), ...links].map((link) => link.id))];
};

// 打开页面后马上记下候选，这样即使立刻离开完成页，之后的页面也知道新活动是哪个
const recordCandidates = () => {
  const jobs = readJobs();
  const latest = jobs.at(-1);
  if (!latest || jobs.every((job) => job.eventId)) return;
  const ids = candidateEventIds(latest.eventName);
  if (ids.length) save('uploadJobs', addCandidates(jobs, ids, isCompletePage()));
};

const fetchEditForm = async (eventId: string) => {
  const res = await fetch(`/events/${eventId}/edit`, { credentials: 'same-origin' });
  if (!res.ok) return null;
  const doc = parseHtml(await res.text());
  const form = doc.querySelector<HTMLFormElement>('#event_form');
  return form && readEvent(form, doc); // 未登录时会转到登录页，没有表单
};

const buildEditFormData = (form: HTMLFormElement, placeId: string, image: ImageData) => {
  const data = new FormData();
  for (const el of form.elements as unknown as HTMLInputElement[]) {
    if (!el.name || el.disabled || el.name === 'place_id') continue;
    if (['file', 'submit', 'button', 'reset', 'image'].includes(el.type)) continue;
    if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) continue;
    data.append(el.name, el.value);
  }
  data.append('place_id', placeId);
  data.append('thumbnail_image', dataUrlToBlob(image.dataUrl), image.name);
  return data;
};

// S3 图片的 Last-Modified（毫秒）；不存在时 S3 返回 403 → null。S3 允许跨域 GET
const imageLastModified = async (url: string) => {
  try {
    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
    return res.ok ? Date.parse(res.headers.get('Last-Modified') ?? '') || 0 : null;
  } catch {
    return null;
  }
};

// 新活动登录后，网站会在后台根据「関連リンク」生成图片（OGP 图或网页截图），约 5 秒后写入 S3，
// 覆盖在此之前上传的图片。所以有链接时先等这张自动图片出现再上传（从登录时算起最多 60 秒）
const SITE_IMAGE_WAIT_MS = 60 * 1000;

const waitForSiteImage = async (url: string, deadline: number) => {
  for (;;) {
    const lm = await imageLastModified(url);
    if (lm === null && Date.now() >= deadline) return null;
    await sleep(2000); // 出现后也再等一下：原图和缩略图可能不是同时写完
    if (lm !== null) return lm;
  }
};

// S3 上的图片是否比 since 更新（上传后几秒内反映）
const waitForNewImage = async (url: string, since: number | null) => {
  for (let i = 0; i < 5; i++) {
    const lm = await imageLastModified(url);
    if (lm !== null && (since === null || lm > since)) return true;
    await sleep(2000);
  }
  return false;
};

// 核对候选，找到这个任务登录的活动。读不到编辑页（未登录、临时错误）的候选留到下次
const identify = async (job: UploadJob) => {
  const others = new Set(readJobs().map((j) => j.eventId));
  const unread: string[] = [];
  for (const id of job.candidates ?? []) {
    if (others.has(id)) continue;
    const edit = await fetchEditForm(id);
    if (!edit) unread.push(id);
    else if (isSameEvent(job, edit)) return updateJob(job, { eventId: id, candidates: undefined });
  }
  updateJob(job, { candidates: unread });
  return null;
};

const MAX_SENDS = 5;
const MANUAL = 'イベント編集画面から手動で追加してください。';

const runJob = async (queued: UploadJob) => {
  let job = queued.eventId ? queued : await identify(queued);
  if (!job?.eventId) return;
  const id = job.eventId;
  const label = `「${job.eventName}」のサムネイル画像`;
  const imageUrl = `${S3_EVENT_IMAGE}${id}_s.jpg`;
  const fail = (message: string) => {
    dropUpload(job!);
    showNotice(message, 'error');
  };

  const first = await fetchEditForm(id);
  if (!first) return;
  if (job.siteImageAt === undefined) {
    const waiting = first.hasLink
      ? showNotice(`サイトによる画像の自動生成を待ってから、${label}をアップロードします。イベンターノート内の別のページに移動しても続きます。`)
      : null;
    const siteImageAt = first.hasLink
      ? await waitForSiteImage(imageUrl, job.createdAt + SITE_IMAGE_WAIT_MS)
      : await imageLastModified(imageUrl);
    waiting?.remove();
    job = updateJob(job, { siteImageAt });
  }
  const siteImageAt = job.siteImageAt ?? null;
  // 有链接却没等到自动图片时，之后出现的图片分不清是自动生成的还是上传的
  const unsure = siteImageAt === null && first.hasLink;

  // 上次发送途中离开了页面：服务器可能已经收到，先确认图片有没有换，避免重复编辑
  let uploaded = !!job.sends && !unsure && (await waitForNewImage(imageUrl, siteImageAt));
  if (!uploaded) {
    if ((job.sends ?? 0) >= MAX_SENDS) return fail(`${label}をアップロードできませんでした。${MANUAL}`);
    // 等待期间用户可能已经编辑过活动：用最新的内容提交；在编辑页换了图时任务已被删除
    const edit = await fetchEditForm(id);
    if (!edit || !getJob(job.createdAt)) return;
    // 读不出会场时上传会清空会场，宁可放弃
    if (job.placeId && !edit.placeId) {
      return fail(`会場情報を正しく読み取れなかったため、${label}の自動アップロードを中止しました。${MANUAL}`);
    }
    job = updateJob(job, { sends: (job.sends ?? 0) + 1 });
    let res: Response;
    try {
      res = await fetch(edit.form.getAttribute('action')!, {
        method: 'POST',
        body: buildEditFormData(edit.form, edit.placeId, job.image),
        credentials: 'same-origin',
      });
    } catch {
      // 通信中断（包括离开页面）：任务留着，下一个页面再试
      showNotice(`${label}を送信できませんでした。次にイベンターノートのページを開いたときに再試行します。`, 'error');
      return;
    }
    if (!res.ok) return fail(`${label}のアップロードに失敗しました（HTTP ${res.status}）。${MANUAL}`);
    uploaded = await waitForNewImage(imageUrl, siteImageAt);
  }

  dropUpload(job);
  markImageUpdated(id); // 即使没能确认反映也记下，之后打开页面时会去取新图
  if (!uploaded) {
    showNotice(`${label}を送信しましたが、反映を確認できませんでした。しばらくしてからイベントページを確認してください。`, 'error');
  } else if (unsure) {
    showNotice(`${label}をアップロードしましたが、サイトの自動生成画像に置き換えられる可能性があります。しばらくしてからイベントページを確認してください。`, 'error');
  } else {
    showNotice(`${label}をアップロードしました。`);
    if (location.pathname.replace(/\/$/, '') === `/events/${id}`) setTimeout(() => location.reload(), 1500);
    else refreshEventImages();
  }
};

// 同时只有一个页面处理。Web Locks 在页面关闭或跳转时由浏览器自动释放，下一个页面（或等着的标签页）马上接手
const withLock = (fn: () => Promise<void>) =>
  navigator.locks ? navigator.locks.request('ene-upload', fn) : fn();

// editingId：正在编辑的活动，图片已放进编辑页的表单（findUpload），不在这里上传
export const processUploads = async (editingId?: string) => {
  recordCandidates();
  const isReady = (job: UploadJob) => !!(job.eventId ? job.eventId !== editingId : job.candidates?.length);
  if (!readJobs().some(isReady)) return;
  await withLock(async () => {
    await sleep(300); // 等其他标签页写入的存储同步过来
    for (const { createdAt } of readJobs()) {
      const job = getJob(createdAt);
      if (!job || !isReady(job)) continue;
      // 通信错误（包括离开页面）时任务留着，下一个页面再试
      await runJob(job).catch(() => {});
    }
  });
};
