'use strict';

class Lifetime {
  #ended = false;

  static end(facet) {
    if (#ended in facet) facet.#ended = true;
    return facet.#ended / 1;
  }
}

module.exports = Lifetime;
