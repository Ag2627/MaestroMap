import mongoose from "mongoose";

const schema = new mongoose.Schema({
  _id: String,
  count: Number,
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

export default mongoose.model("RateBucket", schema);
