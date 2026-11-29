---
title: "LLM 学习 00: 环境与第一个张量"
date: 2026-11-08T16:00:00+08:00
draft: true
description: "文章格式示例: 正文、标签、图片、公式和实验记录."
tags: ["Python", "PyTorch", "LLM"]
categories: ["LLM学习"]
showTableOfContents: true
showTaxonomies: true
math: true
typora-copy-images-to: images
---

这是一篇格式示例和待完善草稿. 环境验证由助手执行; “我的理解”需要我自己写, 不能把示例当成已掌握的学习成果.

## 我想解决的问题

如何运行 Python, 并理解一个张量的形状?

## 最小实验

```python
import torch

x = torch.arange(6, dtype=torch.float32).reshape(2, 3)
print(x.shape)
print(x @ x.T)
```

运行前先预测输出, 再记录实际结果和解释.

## 图片示例

![线性函数示意](images/linear-function.png)

这是一张用于验证绘图和图片引用的函数图, 不是模型训练曲线.

## 公式示例

一个平方误差可以写成 $L=(\hat{y}-y)^2$.

如果 $\hat{y}=wx$, 则:

$$
\frac{\partial L}{\partial w}=2(wx-y)x
$$

## 我的理解

待填写: 用自己的话解释 shape、dtype、device, 以及 * 和 @ 的区别.

## 下一步

自己修改输入形状, 并给结果写一个 assert.

## 参考

- [Raschka 附录 A](https://github.com/rasbt/LLMs-from-scratch/tree/main/appendix-A)
