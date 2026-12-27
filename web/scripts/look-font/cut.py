# 思源宋体（Noto Serif SC，SIL OFL 1.1）取 wght 600 → 首屏一份 + 常用字分片 + song.css。
# 由 chars.mjs cut 调用，不单独跑：它先把要收的字写进 core.txt。许可证全文在字体旁边的 OFL-NotoSerifSC.txt。
import glob, os, sys
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = sys.argv[1]
SRC = os.environ.get('NOTO_SERIF_SC', r'C:\Windows\Fonts\NotoSerifSC-VF.ttf')
PIECES = 16   # 一片约两百字、三十几 KB：一个名字通常落在一两片里

core = set(open(os.path.join(OUT, 'core.txt'), encoding='utf-8').read()) - set('\r\n')
# 一级常用字：GB 2312 的 16 到 55 区，3755 个
common = [bytes([0xA0 + r, 0xA0 + c]).decode('gb2312') for r in range(16, 56) for c in range(1, 95) if not (r == 55 and c > 89)]
assert len(common) == 3755
rest = sorted(set(common) - core)
font = instancer.instantiateVariableFont(TTFont(SRC), {'wght': 600})
have = set(map(chr, font.getBestCmap()))
gone = sorted(core - have)
if gone: print('字体里本来就没有：', ''.join(gone))

def cut(chars, name):
    o = subset.Options(); o.flavor = 'woff2'; o.layout_features = ['kern', 'locl']; o.hinting = False
    o.name_IDs = [0, 1, 2, 5, 13, 14]   # 留着版权与许可两项，公开导出的素材闸门按它们放行
    import copy
    f = copy.deepcopy(font); s = subset.Subsetter(o); s.populate(text=''.join(chars)); s.subset(f); f.flavor = 'woff2'
    p = os.path.join(OUT, name); f.save(p); return os.path.getsize(p)

def ranges(chars):
    out, codes = [], sorted(map(ord, chars)); a = b = codes[0]
    for c in codes[1:] + [None]:
        if c == b + 1: b = c; continue
        out.append(f'U+{a:X}' if a == b else f'U+{a:X}-{b:X}'); a = b = c
    return ', '.join(out)

for p in glob.glob(os.path.join(OUT, 'bridge-song-*.woff2')): os.remove(p)
css = ['/* 由 web/scripts/look-font/chars.mjs cut 生成，不要手改。第一份随首屏下，其余出现了哪一片才下哪一片 */']
total = 0
core = sorted(core & have)
step = -(-len(rest) // PIECES)
for i, chars in enumerate([core] + [rest[k:k + step] for k in range(0, len(rest), step)]):
    name = 'bridge-song-core.woff2' if i == 0 else f'bridge-song-{i:02d}.woff2'
    n = cut(chars, name); total += n
    print(name, len(chars), '字', n // 1024, 'KB')
    css.append(f'@font-face {{ font-family: "Bridge Song"; src: url(./{name}) format("woff2"); font-weight: 600; font-display: {"block" if i == 0 else "swap"}; unicode-range: {ranges(chars)}; }}')
open(os.path.join(OUT, 'song.css'), 'w', encoding='utf-8', newline='\n').write('\n'.join(css) + '\n')
print('合计', total // 1024, 'KB')
