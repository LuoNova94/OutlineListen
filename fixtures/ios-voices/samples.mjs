import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { appleReading } from '../../mobile/src/services/tts/apple.ts';
import { speechUnits } from '../../mobile/src/services/tts/segments.ts';

const [out, reference] = process.argv.slice(2);
const samples = [
  { title: '编号与缩写', reference: '整句', rows: [
    '1. 核对编号123456。选项 A 是现金，选项 B 是银行存款。通过 CPA 考试后，会计师应当如实记录销售收入。',
  ] },
  { title: '题目与选项', reference: '整页', rows: [
    '下列哪些项目属于流动资产？', 'A. 现金', 'B. 银行存款', 'C. 固定资产', 'D. 应收账款',
    '1. 资产', '2. 负债', '编号：123456', '本期应收账款为123456。', '通过CPA考试后，会计师应当如实记录销售收入。',
  ] },
  { title: '多音字', rows: [
    '（2）核对应付账款，金额为1,234.56元。', '3、重分类时，应当注意哪些问题？',
  ] },
];

function render(row) {
  const spoken = speechUnits(row, 84).map(appleReading).join('');
  return /[。？！]$/.test(spoken) ? spoken : spoken + '。';
}
const result = samples.map(({ title, reference: kind, rows }, index) => {
  let compare = Boolean(reference && kind);
  if (compare) {
    for (const [stem, label] of [['male', '男声'], ['female', '女声']]) {
      const file = resolve(reference, label + '·' + kind + '.wav');
      if (!existsSync(file)) { compare = false; break; }
      copyFileSync(file, resolve(out, stem + '-' + index + '.wav'));
    }
  }
  return { title, compare, source: rows.join('\n'), spoken: rows.map(render).join('') };
});
writeFileSync(resolve(out, 'samples.json'), JSON.stringify(result, null, 2));
