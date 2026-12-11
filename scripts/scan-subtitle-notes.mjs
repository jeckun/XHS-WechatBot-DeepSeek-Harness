import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('out');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));

const terms = [
  ['字幕', 6], ['转文字', 8], ['语音转文字', 10], ['语音转写', 10], ['ASR', 8],
  ['语音识别', 8], ['文字稿', 6], ['逐字稿', 6], ['转录', 8], ['提词', 4],
  ['无字幕', 10], ['加字幕', 6], ['自动字幕', 8], ['视频转文字', 12], ['音频转文字', 12],
  ['口播文稿', 8], ['文案提取', 8], ['提取文案', 8], ['Whisper', 10], ['whisper', 10],
  ['ffmpeg', 6], ['yt-dlp', 6], ['视频下载', 6], ['下载视频', 6], ['语音模型', 8],
  ['录音', 4], ['音频', 4], ['识别字幕', 10], ['字幕组', 4], ['双语字幕', 6],
  ['视频文案', 4], ['转写成', 6], ['转成文字', 10], ['文字转语音', 4], ['配音', 3],
];

const results = [];
for (const f of files) {
  const text = fs.readFileSync(path.join(dir, f), 'utf8');
  let score = 0;
  const hits = [];
  for (const [t, w] of terms) {
    const count = text.split(t).length - 1;
    if (count > 0) {
      score += w * Math.min(count, 3);
      hits.push(`${t}x${count}`);
    }
  }
  if (score > 0) results.push({ f, score, hits: hits.join(',') });
}
results.sort((a, b) => b.score - a.score);
for (const r of results.slice(0, 40)) {
  console.log(String(r.score).padStart(4), r.f, '|', r.hits);
}
console.log('total files:', files.length, 'matched:', results.length);
