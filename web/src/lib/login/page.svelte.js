// 整屏登录页的一点共享状态。finishing：登录刚成功、按钮正在画勾——这时身份已经有了，
// 登录页要再留一会儿（LoginCard 据此不卸载它），主页右上的账户胶囊也先别展开成账户卡。
export const loginPage = $state({ finishing: false });
