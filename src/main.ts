import './style.css';
import { initActorPresets, initActorList } from './features/actors';
import { initActorBulk } from './features/actorBulk';
import { initActorSearch } from './features/actorSearch';
import { initAnnounce } from './features/announce';
import { initDatePicker } from './features/date';
import { initDraft, initDraftClear, initEditDraft } from './features/draft';
import { initDuplicateCheck } from './features/duplicateCheck';
import { initEditConfirm } from './features/editConfirm';
import { initEditHistory } from './features/history';
import { refreshEventImages } from './features/imageCache';
import { initPlacePicker } from './features/place';
import { initConfirmBackButton, initFormSnapshot } from './features/snapshot';
import { initSubmitCheck } from './features/submitCheck';
import { initConfirmImage, initEditImagePicker, initImagePicker } from './features/thumbnail';
import { initMinuteOptions, initSmartTime, restoreEditMinutes } from './features/time';
import { processUploads } from './features/upload';
import { isSmartphone } from './lib/page';

// 手机版页面没有 Bootstrap，按钮等用 .ene-sp 下的样式
// （只在活动相关页面：其他页面只有上传图片的提示，不要影响网站自己的按钮）
document.documentElement.classList.toggle('ene-sp', location.pathname.startsWith('/events/') && isSmartphone());

// 通过脚本更新过图片的活动：给图片地址加版本号，避免显示浏览器缓存里的旧图
refreshEventImages();

const path = location.pathname.replace(/\/$/, '');
const editId = path.match(/^\/events\/(\d+)\/edit$/)?.[1];

if (path === '/events/add/confirm') {
  initConfirmBackButton();
  initConfirmImage();
  initDraftClear();
} else if (path === '/events/add') {
  // 分钟选项和会场搜索框要在恢复快照之前准备好，日期和时间的输入框在恢复之后读取下拉框的值
  initMinuteOptions();
  initActorList();
  initActorPresets();
  initActorSearch();
  const actorBulk = initActorBulk();
  const placePicker = initPlacePicker();
  initFormSnapshot(placePicker);
  // ?from_event_id=… 复制登录时页面会预先指定会场
  placePicker?.loadInitial(new URLSearchParams(location.search).get('from_event_id'));
  const date = initDatePicker();
  const time = initSmartTime();
  initAnnounce({ date, time, place: placePicker, actorBulk });
  initDuplicateCheck();
  initSubmitCheck(); // 在时间检查之后注册
  initDraft(placePicker, () => {
    date?.refresh();
    time?.refresh();
  });
  initImagePicker();
} else if (editId) {
  const editConfirm = initEditConfirm(editId); // 原来的值要在其他功能改动表单之前记下
  initMinuteOptions();
  initActorList();
  initActorPresets();
  initActorSearch();
  const actorBulk = initActorBulk();
  const placePicker = initPlacePicker();
  placePicker?.loadInitial(editId);
  const date = initDatePicker();
  const time = initSmartTime();
  initAnnounce({ date, time, place: placePicker, actorBulk });
  initDuplicateCheck(editId);
  initSubmitCheck();
  const refresh = () => {
    date?.refresh();
    time?.refresh();
  };
  initEditHistory(editId, placePicker, refresh);
  restoreEditMinutes(editId).finally(() => {
    editConfirm?.minutesRestored();
    time?.refresh();
    initEditDraft(editId, placePicker, refresh);
  });
  initEditImagePicker(editId);
}

// 登录后的图片上传：离开完成页后，由之后打开的任何页面接着做
processUploads(editId);
