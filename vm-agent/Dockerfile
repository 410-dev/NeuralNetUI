# NeuralNetUI virtual computer: Ubuntu 26.04 with the virtual computer server, the Obscura browser and cloudflared.
#   docker build -t neuralnetui-vm .                 headless (shell, files, browser)
#   docker build --build-arg GUI=1 -t neuralnetui-vm-gui .   with an XFCE desktop on a virtual screen
# Build from the repository root:  docker build -f vm-agent/Dockerfile vm-agent
FROM ubuntu:26.04
ARG GUI=0
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 GUI=${GUI} NNUI_VM_BIND=0.0.0.0 NNUI_VM_PORT=8765
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends python3 curl ca-certificates tar passwd util-linux sudo git less nano procps \
 && if [ "$GUI" = 1 ]; then apt-get install -y -qq --no-install-recommends xvfb xfce4 xfce4-terminal dbus-x11 x11-xserver-utils xdotool imagemagick fonts-noto-cjk; fi \
 && rm -rf /var/lib/apt/lists/*
# Fixed versions with their checksums, the same as in install.sh: change both together.
RUN set -e; case "${TARGETARCH:-amd64}" in \
      arm64) arch=aarch64 cf=arm64 obscura_sha=7822fc44dbc4767d84eafbf1055cafa6f5d69c5a218177c978581211339ad122 cf_sha=4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947 ;; \
      *) arch=x86_64 cf=amd64 obscura_sha=193a552e1a50cdc440bd126d6c1aaa71126b11cb4395bd3b579daa81b320f2a0 cf_sha=758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2 ;; esac \
 && mkdir -p /opt/neuralnetui-vm/bin /etc/neuralnetui-vm /var/lib/neuralnetui-vm \
 && curl -fsSL "https://github.com/h4ckf0r0day/obscura/releases/download/v0.3.0/obscura-${arch}-linux-stealth.tar.gz" -o /tmp/obscura.tgz \
 && curl -fsSL "https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-linux-${cf}" -o /usr/local/bin/cloudflared \
 && echo "$obscura_sha  /tmp/obscura.tgz" | sha256sum -c --quiet && echo "$cf_sha  /usr/local/bin/cloudflared" | sha256sum -c --quiet \
 && tar -xzf /tmp/obscura.tgz -C /opt/neuralnetui-vm/bin --no-same-owner && rm /tmp/obscura.tgz \
 && chmod 755 /opt/neuralnetui-vm/bin/* /usr/local/bin/cloudflared
COPY neuralnetui_vm.py /opt/neuralnetui-vm/neuralnetui_vm.py
COPY entrypoint.sh /usr/local/bin/neuralnetui-vm-entrypoint
RUN chmod 755 /opt/neuralnetui-vm/neuralnetui_vm.py /usr/local/bin/neuralnetui-vm-entrypoint \
 && printf '{"home": "/var/lib/neuralnetui-vm", "obscura": "/opt/neuralnetui-vm/bin/obscura", "stealth": true}\n' > /etc/neuralnetui-vm/config.json
VOLUME ["/home", "/var/lib/neuralnetui-vm"]
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS http://127.0.0.1:8765/health || exit 1
ENTRYPOINT ["/usr/local/bin/neuralnetui-vm-entrypoint"]
