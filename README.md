# Camili Dance 💃

Jogo de dança local com reconhecimento corporal pela webcam e coreografias em vídeo carregadas pelo jogador. O jogo analisa movimentos, identifica possíveis dançarinos e compara as poses de cada participante com uma referência.

## Funcionalidades

- Biblioteca de vídeos locais, importação e análise automática em fila.
- Cache de análise para reutilização nas próximas partidas.
- Modo experimental para 1 a 4 jogadores, com placar individual.
- Webcam exibida apenas como esqueletos coloridos, em janelas independentes.
- Demonstração original para testar o jogo sem adicionar músicas.
- Modo de prática livre com links de vídeo incorporáveis do YouTube (sem pontuação automática).

## Como executar no Windows

1. Instale o [Node.js](https://nodejs.org/) (versão 22 ou superior recomendada).
2. Baixe ou clone este repositório.
3. Execute `iniciar.cmd` e mantenha o terminal aberto durante a partida.
4. Acesse [http://127.0.0.1:4187/](http://127.0.0.1:4187/) caso o navegador não abra automaticamente.

Também é possível iniciar pelo terminal:

```powershell
node server.mjs --open
```

Não é necessário executar `npm install`: o servidor usa módulos nativos do Node.js.

## Adicionar coreografias

Coloque seus próprios vídeos ou vídeos que você tem autorização para utilizar na pasta `musicas` (criada automaticamente), ou use a opção **Importar vídeo** no menu. Clique em **Atualizar biblioteca** para analisar os vídeos pendentes. Após a análise, clique em **Dançar** e permita o acesso à webcam.

O jogo necessita de acesso à internet para carregar o modelo MediaPipe e o ambiente de inferência. A webcam e os vídeos locais são processados no computador; as análises ficam na pasta `musicas/.analises`. Nenhuma imagem da webcam é publicada por este jogo.

## Estrutura

- `public/`: interface, motor do jogo e análise de poses.
- `server.mjs`: servidor HTTP local, biblioteca e armazenamento das análises.
- `iniciar.cmd`: inicializador para Windows.
- `Camili Dance.html`: versão independente, com limitações de armazenamento local.
- `tests/`: testes automatizados com exemplos sintéticos.

## Testes

```powershell
node --test tests/choreography.test.mjs tests/library-background.test.mjs
```

## Observações

A detecção e a pontuação são experimentais. A precisão depende da iluminação, do espaço de captura, da webcam e da qualidade das poses detectadas. Referências e jogadores podem ser perdidos em movimentos rápidos ou quando o corpo sai do quadro.

Este repositório não inclui músicas, vídeos de terceiros, caches de pose ou executáveis do Node.js. O projeto é independente; utilize apenas materiais que você tenha autorização para usar.
