import mongoose from "mongoose";

export function createDatabaseConnector(database = mongoose) {
  let pendingConnection;

  return function connectDB(uri) {
    if (pendingConnection) return pendingConnection;
    if (database.connection.readyState === 1) return Promise.resolve();

    pendingConnection = Promise.resolve()
      .then(() => database.connect(uri, { serverSelectionTimeoutMS: 5000 }))
      .catch(() => {
        throw new Error("MongoDB connection failed. Check MONGO_URI and database availability.");
      })
      .finally(() => {
        pendingConnection = undefined;
      });
    return pendingConnection;
  };
}

export default createDatabaseConnector();
