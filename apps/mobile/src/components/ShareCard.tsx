import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { G, Path, Rect, Image as SvgImage, Text as SvgText } from 'react-native-svg';
import qrcode from 'qrcode-generator';
import type { SharePayload, ShareIllustrationPayload } from '@life/core';

export function wrapCardText(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  let used = 0;
  for (const character of Array.from(text)) {
    if (character === '\r') continue;
    if (character === '\n') {
      lines.push(line);
      line = '';
      used = 0;
      continue;
    }
    const units = /^[\u0020-\u007e]$/.test(character) ? 0.6 : 1;
    if (used + units > width) {
      lines.push(line);
      line = '';
      used = 0;
    }
    line += character;
    used += units;
  }
  lines.push(line);
  return lines;
}

const qr = qrcode(0, 'M');
qr.addData('life-scribe://open', 'Byte');
qr.make();
const qrCount = qr.getModuleCount();
const qrPath = Array.from({ length: qrCount }, (_, row) =>
  Array.from({ length: qrCount }, (_, column) =>
    qr.isDark(row, column) ? `M${(column + 4) * 4} ${(row + 4) * 4}h4v4h-4z` : '',
  ).join(''),
).join('');
export type ShareCardHandle = { png: () => Promise<string> };

export type ShareForm = 'illustrated' | 'text' | 'image';
export const ShareCard = forwardRef<
  ShareCardHandle,
  { payload: SharePayload; form?: ShareForm; illustration?: ShareIllustrationPayload }
>(function ShareCard({ payload, form = 'text', illustration }, ref) {
  const svg = useRef<Svg>(null);
  const [width, setWidth] = useState(300);
  const [loadedImage, setLoadedImage] = useState('');
  const hasImage = form !== 'text';
  const title = form === 'image' ? [] : wrapCardText(payload.title, 18);
  const body = form === 'image' ? [] : wrapCardText(payload.text, 21);
  const imageTop = 140 + title.length * 64;
  const bodyTop = hasImage ? imageTop + 1010 : 180 + title.length * 64;
  const height = Math.max(1080, bodyTop + body.length * 66 + 230);
  const tooLong = body.length > 50 || title.length > 4 || height > 4096;
  useImperativeHandle(
    ref,
    () => ({
      png: () =>
        new Promise((resolve, reject) => {
          if (
            tooLong ||
            !svg.current ||
            (hasImage && (!illustration || loadedImage !== illustration.checksum))
          ) {
            reject(new Error(tooLong ? 'SHARE_CARD_TOO_LONG' : 'SHARE_IMAGE_FAILED'));
            return;
          }
          const timeout = setTimeout(() => reject(new Error('SHARE_IMAGE_FAILED')), 15000);
          svg.current.toDataURL(
            (encoded) => {
              clearTimeout(timeout);
              resolve(encoded);
            },
            { width: 1080, height },
          );
        }),
    }),
    [height, tooLong, hasImage, illustration?.checksum, loadedImage],
  );
  if (tooLong) return <Text>分享文字过长，请减少文字或空行后再预览。</Text>;
  if (hasImage && !illustration) return <Text>请先选用通过检查的显影插画。</Text>;
  return (
    <View
      testID="share-card-preview"
      style={{ width: '100%', maxWidth: 600, alignSelf: 'center' }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <Svg
        ref={svg}
        width={width}
        height={(height * width) / 1080}
        viewBox={`0 0 1080 ${height}`}
        accessibilityLabel="脱敏分享卡预览"
      >
        <Rect width={1080} height={height} fill="#f5f3ed" />
        <Rect
          x={38}
          y={38}
          width={1004}
          height={height - 76}
          rx={10}
          fill="#fffdf8"
          stroke="#dfe4d7"
          strokeWidth={2}
        />
        <Path d="M80 100h920" stroke="#dce3d3" strokeWidth={2} />
        <SvgText x={80} y={80} fill="#70816d" fontSize={22} letterSpacing={5}>
          生平 · LIFE SCRIBE
        </SvgText>
        {title.map((line, index) => (
          <SvgText
            key={`t-${index}`}
            x={80}
            y={165 + index * 64}
            fill="#293a32"
            fontFamily="serif"
            fontSize={50}
          >
            {line}
          </SvgText>
        ))}
        {hasImage && illustration && (
          <>
            <SvgImage
              key={illustration.checksum}
              x={80}
              y={imageTop}
              width={920}
              height={920}
              href={`data:image/png;base64,${illustration.base64}`}
              preserveAspectRatio="xMidYMid meet"
              onLoad={() => setLoadedImage(illustration.checksum)}
            />
            <SvgText x={80} y={imageTop + 960} fill="#70816d" fontSize={22}>
              {illustration.label}
            </SvgText>
          </>
        )}
        {body.map((line, index) => (
          <SvgText
            key={`b-${index}`}
            x={80}
            y={bodyTop + index * 66}
            fill="#34483a"
            fontFamily="serif"
            fontSize={42}
          >
            {line || ' '}
          </SvgText>
        ))}
        <Path d={`M80 ${height - 192}h920`} stroke="#dce3d3" strokeWidth={2} />
        <SvgText x={80} y={height - 138} fontSize={22} fill="#70816d">
          {payload.label}
        </SvgText>
        <SvgText x={80} y={height - 88} fontSize={20} fill="#70816d">
          生活的一页，由自己决定如何寄出
        </SvgText>
        <Rect x={820} y={height - 175} width={(qrCount + 8) * 4} height={(qrCount + 8) * 4} fill="#fff" />
        <G transform={`translate(820,${height - 175})`}>
          <Path d={qrPath} fill="#293a32" />
        </G>
      </Svg>
    </View>
  );
});
