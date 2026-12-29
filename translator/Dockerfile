FROM python:3.13-slim-bookworm
RUN pip install --no-cache-dir ctranslate2==4.* sentencepiece==0.2.*
ADD --checksum=sha256:1d1cd5e9540c6b38c258bed002a42d3b311b8a189acb74feaa311ef30d175c5b https://argos-net.com/v1/translate-en_pb-1_9.argosmodel /tmp/model.zip
RUN python -c "import zipfile; zipfile.ZipFile('/tmp/model.zip').extractall('/tmp/m')" && mv /tmp/m/* /model && rm -rf /tmp/m /tmp/model.zip && chmod -R a+rX /model
COPY translate.py /translate.py
# Roda como usuário sem privilégios; o modelo e o script só precisam de leitura (a+rX acima).
# Em produção o QA Hub ainda força --user/--cap-drop ALL; isto é defesa em profundidade.
RUN useradd --create-home --uid 1000 appuser
USER appuser
CMD ["python", "/translate.py"]
