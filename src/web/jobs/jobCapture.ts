export async function encodeJobCapture(file: File): Promise<{ mimeType: 'image/jpeg'; data: string }> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('PNG, JPEG, WebP 캡처를 올려 주세요.');
  if (file.size > 16 * 1024 * 1024) throw new Error('16MB 이하의 캡처를 올려 주세요.');
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('캡처를 열 수 없습니다. 다른 파일을 올려 주세요.');
  });
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2800 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('이 브라우저에서 캡처를 처리할 수 없습니다.');
    context.fillStyle = '#fff'; // check-ui: ignore 캡처 압축 전에 투명 픽셀을 흰 배경으로 합성한다.
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.75, 0.55]) {
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (data && data.length <= 900_000) return { mimeType: 'image/jpeg', data };
    }
    throw new Error('캡처가 너무 큽니다. 공고가 보이는 부분만 잘라서 올려 주세요.');
  } finally {
    image.close();
  }
}
