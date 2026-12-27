// 新设置外壳用到的控件，只从这里拿，都是多孔桥那一套（../look/，用法见它的 README.md）。look 里缺的补进 look，不在设置里仿一份。
//
// 外壳、直达高亮、拨测脚本靠这几样，改控件时要保住：
// - Row 的 id 写成 data-row，live 写成 data-live；Section 的 id 写成 data-sec。高亮、拖滑块时退开只认这几个属性。
// - 开关是 role="switch"，分段与选择页是 role="radio"，下拉是 role="listbox"；都念得出是哪一项（aria-label）。
// - 弹层、下拉、行下的确认经 <Look layer> 登记返回层，名字 settings:dialog；Esc 由最上面那层自己关，关完不再冒到外壳。
// - 拨测脚本按类名找的几样集中在 web/scripts/settings-qa/lib/session.mjs 的 SEL：换了类名就改那一处。
//
// 共用面板（模型中心、插件页、协作……）用的还是 ios27 与 desktop/kit 的控件，颜色由 compat.css 换；外面包一层 <div class="lk-raw">，
// 这里给标签打的底样式就不进去。
import './compat.css';

export * from '../look/index.js';
