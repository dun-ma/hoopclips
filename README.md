# 刚才那球 · HoopClips

把一场篮球录像剪成带排名的进球集锦，保留出手前的进攻，下载 MP4。

**[打开网页版，选择比赛录像](https://dun-ma.github.io/hoopclips/)**

1. 点 **选择比赛录像**，选手机或电脑里的视频。整场比赛推荐用电脑，优先选 H.264 编码的 MP4。
2. 点 **生成十佳球**。想按时间顺序回看，可以把「剪辑方式」改为「精彩回合」或「全部进球」。
3. 看成片，点下方的数字跳到对应回合，再点 **下载 MP4**。手边没有录像可以先点「看样片」。

十佳球最多选 10 个回合，从后往前倒数。转播录像借助两队比分变化找进球，半场录像会用到篮筐和篮网画面。剪辑在浏览器里完成，处理期间请保持页面打开。

## 实际剪得怎么样

湖人对掘金的 8 分钟转播里，「全部进球」剪中 10 球，包括 1 个罚球。十佳球模式导出了另外 9 个运动战回合。

社区三对三的三个连续片段里，实际进了 7 球，成片覆盖 6 球，漏 1 球，另误剪 1 段。有一球画面剪对了，得分方判错了。比分延迟更新、切机位和篮筐被遮挡，都会影响结果。分享前可以在结果页逐球看一遍。[查看逐球测试记录](qa/NBA验收.md)

## 在自己的电脑运行源码

需要 Python 3.8 或更新版本。在项目目录运行以下命令。第一次会下载并校验视频运行库、识别模型和网页样片。

```sh
python3 tools/prepare.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

浏览器打开 `http://127.0.0.1:8000/`。只想处理自己的录像，可用 `python3 tools/prepare.py --without-demo` 跳过样片。准备完成的 `dist/` 也可以部署到支持 HTTPS 的静态网站。

## 开发和核验

前端、识别和剪辑代码在 `dist/`，MP4 导出在 `dist/vendor/export.js`。模型、视频运行库和字体的许可分别随 [第三方依赖](dist/vendor/NOTICE.txt) 和 [字体文件](dist/fonts/) 提供。网页样片取自 NACTV 的 Shilo 三对三比赛。[录像来源](https://archive.org/details/nactvmb-Shilo_3v3_Basketball_Tournament_Finals_Semi_finals_on_October_26_2024.)

用 Node.js 22.7+ 运行剪辑测试。用 Python 对照已保存的浏览器输出与人工标注，可复核上面的进球数。

```sh
node --test qa/broadcast-edit.test.mjs
python3 qa/compare.py 2023-wcf-g1 qa/observed/2023-wcf-g1.json
python3 qa/compare.py potstown-3v3-final qa/observed/potstown-3v3-final.json
```

[比分数字识别模型的训练方法](tools/score-digit-training.md)
