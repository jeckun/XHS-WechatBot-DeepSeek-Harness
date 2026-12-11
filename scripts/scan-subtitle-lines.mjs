import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('out');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));

// lines that talk about turning audio/video into text or subtitles
const lineRe = /(视频|音频|录音|播客|直播)[^。！？\n]{0,40}(转成|转为|变成|提取|识别|生成|扒|抓)[^。！？\n]{0,20}(文字|字幕|文案|逐字稿|文字稿|文本)|(字幕|文案|逐字稿|文字稿)[^。！？\n]{0,40}(提取|识别|转写|转录|生成)|口播(文案|稿|逐字稿)|无人声|无字幕/;

for (const f of files) {
  const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
  const out = [];
  lines.forEach((l, i) => {
    if (!lineRe.test(l)) return;
    // ignore meta footers about ASR corrections
    if (/ASR|语音识别|语音转写|语音转文字|识别误差|识别不准|识别偏差|识别得|按上下文/.test(l)) return;
    out.push(`${i + 1}: ${l.trim().slice(0, 260)}`);
  });
  if (out.length) {
    console.log('### ' + f);
    console.log(out.join('\n'));
    console.log();
  }
}
