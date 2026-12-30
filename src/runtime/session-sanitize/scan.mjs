import { readJsonlBatches } from '../session-jsonl.mjs';
import { deadLine } from './blocks.mjs';

/**
 * 扫 [start, end)（start 必须是行首），只读不改。返回：
 *  touched / dropped 有死块的行数 / 其中整行要删的行数；first 第一处的字节位置（没有 = -1）；
 *  dead 这些行的起始位置；drop 被删的 uuid → parentUuid；done 扫到的最后一个完整行之后的位置。
 */
export async function scanDeadThinking(file, start, end, { signal } = {}) {
  const hits = { touched: 0, dropped: 0, first: -1, dead: new Set(), drop: new Map(), done: start };
  for await (const batch of readJsonlBatches(file, start, end, { signal })) {
    let at = hits.done;
    for (const line of batch.lines) {
      const dead = deadLine(line);
      if (dead) {
        if (!hits.touched++) hits.first = at;
        hits.dead.add(at);
        if (!dead.rest.length) {
          hits.dropped++;
          if (dead.o.uuid != null) hits.drop.set(dead.o.uuid, dead.o.parentUuid ?? null);
        }
      }
      at += line.length + 1;
    }
    hits.done = batch.done;
  }
  return hits;
}
