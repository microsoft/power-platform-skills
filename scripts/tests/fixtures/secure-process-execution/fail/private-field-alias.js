'use strict';

const childProcess = require('child_process');

class Runner {
  #run = childProcess.execSync;

  go() {
    return this.#run(process.env.COMMAND);
  }
}

module.exports = Runner;
