FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates curl git python3 python3-venv build-essential \
    && rm -rf /var/lib/apt/lists/*
USER node
ENV NVM_DIR=/home/node/.nvm
RUN mkdir "$NVM_DIR" && curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh -o /tmp/install-nvm.sh \
    && PROFILE=/home/node/.bashrc bash /tmp/install-nvm.sh && rm /tmp/install-nvm.sh
WORKDIR /work
CMD ["bash", "-i"]
