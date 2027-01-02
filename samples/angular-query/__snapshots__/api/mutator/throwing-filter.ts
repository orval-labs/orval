/** Shows whether a request function ran its `paramsFilter`. */
export const throwingFilter = (_params: object): Record<string, string> => {
  throw new Error('The filter ran.');
};
