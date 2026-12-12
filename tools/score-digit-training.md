# 低清转播比分识别模型

网页在常规读数器未定位到比分牌时，按需载入 `dist/broadcast-digit-weights.js`。两组模型把一个 32 × 16 像素的灰度数字区域读为比分。每组使用三层全连接网络，层宽为 512、128、64、23。最后一层分别预测百位、十位和个位。

训练图片全部由数字 0 至 150 合成。第一组生成 57,000 张，第二组生成 86,000 张。每组保留最后 3,000 张用于验证。两组都加入模糊、缩放、裁切偏差和噪声，第二组额外加入细扫描线和亮度变化。NumPy 随机种子为 23，PyTorch 为 29。浏览器使用 int8 量化权重，按 45% 和 55% 合并两组模型的输出。

从项目根目录运行下面的命令。在虚拟环境中安装训练依赖即可。

```sh
python3 -m pip install numpy==2.5.0 torch==2.12.1 Pillow==12.2.0 scipy==1.18.0 matplotlib==3.11.0
python3 tools/train_score_digits.py --font-dir /tmp/hoopclips-training-fonts --output dist/broadcast-digit-weights.js
```

基础字体随 Matplotlib 提供。脚本还会下载四个开源字体文件并校验 SHA-256，本地已有匹配文件时直接使用缓存。部署的网页只使用模型权重。[DejaVu](https://dejavu-fonts.github.io/) · [Anton](https://github.com/google/fonts/tree/main/ofl/anton) · [Archivo Black](https://github.com/google/fonts/tree/main/ofl/archivoblack) · [Barlow](https://github.com/google/fonts/tree/main/ofl/barlow) · [Barlow Condensed](https://github.com/google/fonts/tree/main/ofl/barlowcondensed)
