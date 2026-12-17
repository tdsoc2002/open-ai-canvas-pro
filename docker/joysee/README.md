# 乐见站发布包

从准备发版的源码提交构建 Vite 产物，将 `joysee_web_image` 设为本次乐见站 Web 镜像的独立标签，再在仓库根目录运行下列命令。脚本将 Web 镜像配方、Nginx 配置及前端产物放入独立构建上下文。

```bash
release_dir=$(bash scripts/prepare-joysee-release.sh web/dist) &&
docker build -f "$release_dir/web/Web.Dockerfile" \
  --build-arg BUILD_COMMIT="$(git rev-parse HEAD)" \
  --build-arg BUILD_VERSION="$(cat VERSION)" \
  -t "$joysee_web_image" "$release_dir/web"
```

切换前用发布目录的 `compose.sh config` 核对最终的 `services.web.image`。

包根目录的 `joysee-canvas.vhost` 保持现有切站脚本所需的文件名。乐见站初装和恢复从该文件安装 HTTPS 虚拟主机，常规 Web 镜像更新继续沿用宿主机上的站点配置。
