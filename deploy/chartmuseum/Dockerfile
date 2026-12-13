ARG CHARTMUSEUM_IMAGE=ghcr.io/helm/chartmuseum:v0.16.2
FROM ${CHARTMUSEUM_IMAGE}

# Pre-packaged ModelSphere open-source charts (*.tgz) placed under ./charts/ before docker build.
COPY charts/ /charts/

ENV PORT=8080 \
    STORAGE=local \
    STORAGE_LOCAL_ROOTDIR=/charts \
    DEPTH=0 \
    ALLOW_OVERWRITE=true \
    DISABLE_API=false

EXPOSE 8080
