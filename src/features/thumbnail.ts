import { dataUrlToBlob, S3_EVENT_IMAGE } from '../lib/image';
import { showNotice } from '../lib/notice';
import { insertField, isSmartphone } from '../lib/page';
import { load, save, type ImageData } from '../lib/storage';
import { markImageUpdated } from './imageCache';
import { uploadSize } from './imageRules';
import { isReturning } from './snapshot';
import { dropUpload, findUpload, queueUpload } from './upload';

// 登录页没有图片字段（确认页靠隐藏字段转交数据，文件无法带过去），只有编辑页能上传 thumbnail_image。流程：
//   登录页选图（draftImage）→ 确认页点「登録する」时转为上传任务（uploadJobs）
//   → 登录完成后由 upload.ts 找到新活动并上传
const SERVER_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif'];

const readAsDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('画像を読み込めませんでした'));
  img.src = src;
});

// 服务器端支持的格式、尺寸也没问题时原样保存；其他格式（如 WebP）或长边不超过 700 的图
// （服务器会返回 500，见 imageRules.ts）用 canvas 转成 JPEG，后者同时放大到长边 701
const normalizeImage = async (file: Blob, fileName = ''): Promise<ImageData> => {
  const dataUrl = await readAsDataUrl(file);
  const name = fileName || 'thumbnail';
  const img = await loadImage(dataUrl);
  const size = uploadSize(img.naturalWidth, img.naturalHeight);
  if (!size && SERVER_IMAGE_TYPES.includes(file.type)) return { dataUrl, name, type: file.type };
  const canvas = Object.assign(document.createElement('canvas'), size ?? { width: img.naturalWidth, height: img.naturalHeight });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.92), name: name.replace(/\.[^.]*$/, '') + '.jpg', type: 'image/jpeg' };
};

const firstImageFile = (files?: FileList | null) => [...(files ?? [])].find((f) => f.type.startsWith('image/'));

// 图片选择框（拖入 / Ctrl+V / 文件选择），登录页和编辑页共用
const createImageDrop = (onImage: (image: ImageData) => void, onRemove: () => void) => {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="ene-drop" tabindex="0"></div>
    <input type="file" accept="image/*" style="display:none">
  `;
  const drop = wrap.querySelector<HTMLElement>('.ene-drop')!;
  const picker = wrap.querySelector('input')!;

  const clear = () => {
    drop.textContent = isSmartphone()
      ? 'タップして画像を選択'
      : 'ここに画像をドラッグ＆ドロップ / Ctrl+V で貼り付け / クリックしてファイルを選択';
  };
  const show = (dataUrl: string) => {
    const remove = Object.assign(document.createElement('input'), { type: 'button', className: 'btn btn-small', value: '画像を取り消す' });
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      onRemove();
      clear();
    });
    drop.replaceChildren(Object.assign(document.createElement('img'), { src: dataUrl }), remove);
  };
  const accept = async (file?: File) => {
    if (!file) return;
    try {
      const image = await normalizeImage(file, file.name);
      onImage(image);
      show(image.dataUrl);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  drop.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    accept(firstImageFile(picker.files));
    picker.value = '';
  });

  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  drop.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    drop.classList.add('ene-over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('ene-over'));
  drop.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    drop.classList.remove('ene-over');
    accept(firstImageFile(e.dataTransfer!.files));
  });
  // 图片没拖到框里时，浏览器默认会打开图片并离开本页，导致已填内容丢失
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
  // 剪贴板里有图片时才接管，粘贴文字不受影响
  document.addEventListener('paste', (e) => {
    const file = firstImageFile(e.clipboardData?.files);
    if (!file) return;
    e.preventDefault();
    accept(file);
  });

  clear();
  return { element: wrap, show };
};

// 复制登录（?from_event_id=…）的原活动图片。官方的复制不带图片，而巡演、DAY1/DAY2 多半用同一张宣传图。
// 1000×1000 是网站按链接生成的网页截图（上传的图最大 700×700），不复制；没有图片时 S3 返回 403
const SCREENSHOT_SIDE = 1000;
const fetchSourceImage = async (eventId: string) => {
  const res = await fetch(`${S3_EVENT_IMAGE}${eventId}.jpg?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    if (img.naturalWidth === SCREENSHOT_SIDE && img.naturalHeight === SCREENSHOT_SIDE) return null;
  } finally {
    URL.revokeObjectURL(url);
  }
  return normalizeImage(blob, `${eventId}.jpg`);
};

// 登录页：选中的图片存入 draftImage，登录完成后自动上传
export const initImagePicker = () => {
  const submitRow = document.querySelector('#event_form input[type="submit"]')?.closest('tr');
  if (!submitRow) return;
  // 新打开的登录页从空白开始；只有从确认页返回时才沿用之前选的图片
  if (!isReturning) save('draftImage', null);

  const cell = insertField(submitRow, 'サムネイル画像');
  const copied = Object.assign(document.createElement('p'), { className: 'ene-image-note', hidden: true });
  const picker = createImageDrop(
    (image) => {
      save('draftImage', image);
      copied.hidden = true;
    },
    () => {
      save('draftImage', null);
      copied.hidden = true;
    },
  );
  cell.append(picker.element, copied, Object.assign(document.createElement('p'), {
    className: 'ene-image-note',
    textContent: '登録完了後、イベント編集機能を使って自動でアップロードします。',
  }));
  const draft = load('draftImage', null);
  if (draft) return picker.show(draft.dataUrl);

  const sourceId = new URLSearchParams(location.search).get('from_event_id');
  if (!sourceId || isReturning) return;
  fetchSourceImage(sourceId).then((image) => {
    // 取图期间用户自己选了图时不覆盖
    if (!image || load('draftImage', null)) return;
    save('draftImage', image);
    picker.show(image.dataUrl);
    copied.textContent = 'コピー元のイベントの画像を引き継ぎました。不要なら「画像を取り消す」を押してください。';
    copied.hidden = false;
  }).catch(() => {});
};

// 手机版编辑页没有图片栏，表单也不是 multipart。提交地址（edit/complete）和电脑版相同，
// 所以补上 thumbnail_image 栏位和当前图片，并把表单改成 multipart
const addMissingImageField = (eventId: string) => {
  const form = document.querySelector<HTMLFormElement>('#event_form');
  const submitRow = form?.querySelector('input[type="submit"]')?.closest('tr');
  if (!form || !submitRow) return null;
  form.enctype = 'multipart/form-data';
  const input = Object.assign(document.createElement('input'), { type: 'file', name: 'thumbnail_image', accept: 'image/*' });
  // 没有图片时 S3 返回 403，加载失败就去掉
  const current = Object.assign(document.createElement('img'), { src: `${S3_EVENT_IMAGE}${eventId}_s.jpg?t=${Date.now()}` });
  current.addEventListener('error', () => current.remove());
  insertField(submitRow, 'サムネイル画像').append(current, input);
  return input;
};

const setInputFile = (input: HTMLInputElement, image: ImageData) => {
  const transfer = new DataTransfer();
  transfer.items.add(new File([dataUrlToBlob(image.dataUrl)], image.name, { type: image.type }));
  input.files = transfer.files;
};

// 不选新图片保存时，只要有「関連リンク」网站就会按链接重新生成图片、覆盖现在的图（imageRules.ts）。
// 没选新图就是不想改图，所以这时把现在的图一起重新上传（会缩到 700 以内）。没有链接时不会重新生成，不必上传
const keepCurrentImage = (eventId: string, input: HTMLInputElement) => {
  const form = input.form;
  const link = form?.elements.namedItem('link') as HTMLTextAreaElement | null;
  if (!form || !link || typeof DataTransfer !== 'function') return;
  // S3 允许跨域 GET；没有图片时返回 403 → null
  const current = (async () => {
    const res = await fetch(`${S3_EVENT_IMAGE}${eventId}.jpg?t=${Date.now()}`, { cache: 'no-store' });
    return res.ok ? normalizeImage(await res.blob(), `${eventId}.jpg`) : null;
  })().catch(() => null);
  let loaded: ImageData | null | undefined; // undefined：还在取
  current.then((image) => { loaded = image; });
  const fill = (image: ImageData | null) => {
    try {
      if (image) setInputFile(input, image);
    } catch {
      // 放不进文件时只能让网站重新生成
    }
  };

  form.addEventListener('submit', (e) => {
    if (e.defaultPrevented || input.files?.length || !link.value.trim()) return;
    if (loaded !== undefined) return fill(loaded);
    // 刚打开页面就提交、现在的图还没取到：等取到再提交
    e.preventDefault();
    current.then((image) => {
      fill(image);
      HTMLFormElement.prototype.submit.call(form);
    });
  });
};

// 编辑页：选中的图片直接放进原生的 thumbnail_image 字段，随「編集完了」一起提交
export const initEditImagePicker = (eventId: string) => {
  const input = document.querySelector<HTMLInputElement>('#event_form input[type="file"][name="thumbnail_image"]')
    ?? addMissingImageField(eventId);
  if (!input) return;
  input.style.display = 'none';
  const current = input.parentElement?.querySelector('img');
  if (current) {
    const label = Object.assign(document.createElement('p'), { className: 'ene-image-note', textContent: '現在の画像' });
    current.before(label);
    current.addEventListener('error', () => label.remove());
    Object.assign(current.style, { display: 'block', marginBottom: '10px', maxWidth: '100%' });
  }
  keepCurrentImage(eventId, input);
  const picker = createImageDrop(
    (image) => {
      try {
        setInputFile(input, image);
      } catch {
        // 浏览器不支持用脚本放入文件时，改用原生的文件选择栏
        input.style.display = '';
        showNotice('この端末では画像を自動で設定できません。下のファイル選択欄から画像を選んでください。', 'error');
      }
    },
    () => {
      input.value = '';
      dropUpload(job);
    },
  );
  // 刚登录的活动、图片还没上传完就打开了编辑页：把那张图作为新图片放进来，随表单一起提交。
  // 否则保存时会带上「现在的图」（网站自动生成的）。不提交就离开时，由下一个页面继续上传
  const job = input.form ? findUpload(eventId, input.form) : undefined;
  if (job) {
    try {
      setInputFile(input, job.image);
      picker.show(job.image.dataUrl);
    } catch {
      // 放不进文件时，离开编辑页后仍由 upload.ts 上传
    }
  }
  picker.element.append(Object.assign(document.createElement('p'), {
    className: 'ene-image-note',
    textContent: '新しい画像は「編集完了」を押すと保存されます。選ばなければ現在の画像のままです。',
  }));
  input.after(picker.element);
  // 选了新图片提交时记下，之后打开活动页能立刻看到新图（绕过浏览器缓存）
  input.form?.addEventListener('submit', () => {
    if (!input.files?.length) return;
    markImageUpdated(eventId);
    dropUpload(job);
  });
};

// 确认页：显示待上传的图片，点「登録する」时登记上传任务
export const initConfirmImage = () => {
  const form = document.querySelector<HTMLFormElement>('form[action="/events/add/complete"]');
  const image = load('draftImage', null);
  if (!form || !image) return;
  const cell = insertField(form.querySelector('input[type="submit"]')!.closest('tr')!, 'サムネイル画像');
  cell.innerHTML = `<img style="max-width:100%;max-height:200px"><br><span class="s">登録完了後に自動でアップロードします</span>`;
  cell.querySelector('img')!.src = image.dataUrl;

  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value;
  form.addEventListener('submit', () => {
    queueUpload({ image, eventName: value('event_name'), placeId: value('place_id') });
  });
};
