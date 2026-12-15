ARG CHARTMUSEUM_IMAGE=ghcr.io/helm/chartmuseum:v0.16.3
FROM ${CHARTMUSEUM_IMAGE}

# Pre-packaged ModelSphere open-source charts (*.tgz) placed under ./charts/ before docker build.
COPY --chown=1000:0 --chmod=0775 charts/ /charts/

USER 1000
EXPOSE 8080

ENTRYPOINT ["/chartmuseum"]
CMD ["--storage=local", "--storage-local-rootdir=/charts", "--port=8080", "--depth=0", "--allow-overwrite"]
