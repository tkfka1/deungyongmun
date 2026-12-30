export async function encodeJobCapture(file: File, purpose: 'import' | 'cover' = 'import'): Promise<{ mimeType: 'image/jpeg'; data: string }> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('PNG, JPEG, WebP 이미지를 올려 주세요.');
  if (file.size > 16 * 1024 * 1024) throw new Error('16MB 이하의 이미지를 올려 주세요.');
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('이미지를 열 수 없습니다. 다른 파일을 올려 주세요.');
  });
  try {
    const canvas = document.createElement('canvas');
    // 긴 공고 캡처는 세로 해상도를 유지하되, 새 공고의 한글 본문과 합쳐도 요청 크기 안에 들어가도록 압축한다.
    const cover = purpose === 'cover';
    const limit = cover ? 810_000 : 900_000;
    let scale = cover
      ? Math.min(1, 2560 / image.width, 4600 / image.height, Math.sqrt(6_000_000 / (image.width * image.height)))
      : Math.min(1, 2800 / Math.max(image.width, image.height));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('이 브라우저에서 이미지를 처리할 수 없습니다.');
    for (let attempt = 0; attempt < (cover ? 3 : 1); attempt++) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.fillStyle = '#fff'; // check-ui: ignore 캡처 압축 전에 투명 픽셀을 흰 배경으로 합성한다.
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      let length = 0;
      for (const quality of [0.9, 0.75, 0.55]) {
        const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
        if (!data) break;
        length = data.length;
        if (length <= limit) return { mimeType: 'image/jpeg', data };
      }
      // 색이 복잡한 회사 사진은 품질 조절만으로 부족할 때 원본에서 다시 축소한다.
      scale *= length ? 0.9 * Math.sqrt(limit / length) : 0.75;
    }
    throw new Error('이미지가 너무 큽니다. 필요한 부분만 잘라서 올려 주세요.');
  } finally {
    image.close();
  }
}
