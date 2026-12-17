// S3 上的活动图片：{id}.jpg（原图）和 {id}_s.jpg（缩略图）
export const S3_EVENT_IMAGE = 'https://eventernote.s3.amazonaws.com/images/events/';

export const dataUrlToBlob = (dataUrl: string) => {
  const [header, base64] = dataUrl.split(',');
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: header.match(/data:([^;]+)/)![1] });
};
