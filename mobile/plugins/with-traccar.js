// Config plugin для react-native-traccar-client-sdk.
//
// Нативный SDK собран Kotlin 2.4, а Expo SDK 57 собирает проект Kotlin 2.1.20.
// Документация Traccar для React Native требует ослабить проверку версии метаданных Kotlin
// в android/build.gradle. Папку android/ генерирует prebuild, поэтому правим её только здесь.
// https://www.traccar.org/traccar-client-sdk-react-native/
const { withProjectBuildGradle } = require('expo/config-plugins');

const MARKER = '// field-tracker: traccar kotlin metadata';

const BLOCK = `
${MARKER}
allprojects {
  tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
    compilerOptions {
      freeCompilerArgs.add("-Xskip-metadata-version-check")
    }
  }
}
`;

function addKotlinFlag(contents) {
  if (contents.includes(MARKER)) return contents;
  return `${contents.trimEnd()}\n${BLOCK}`;
}

const withTraccar = (config) =>
  withProjectBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('with-traccar: ожидался android/build.gradle на Groovy');
    }
    cfg.modResults.contents = addKotlinFlag(cfg.modResults.contents);
    return cfg;
  });

module.exports = withTraccar;
module.exports.addKotlinFlag = addKotlinFlag;
