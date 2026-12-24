let _userId = '';
export const setCurrentUser = (id: string) => { _userId = id; };
export const getCurrentUser = () => _userId;
